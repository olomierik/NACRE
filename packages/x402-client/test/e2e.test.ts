import { receiptSchema, verifyReceipt, receiptDomain } from '@aetherpay/core';
import { bondedHono } from '@bonded/x402-seller/hono';
import { createBondedSeller, RECEIPT_HEADER } from '@bonded/x402-seller';
import { encodePaymentResponseHeader } from '@x402/core/http';
import { Hono } from 'hono';
import type { Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { createBondedClient } from '../src/index.js';

const registry: Hex = `0x${'11'.repeat(20)}`;
const signerKey = generatePrivateKey();
const signer = privateKeyToAccount(signerKey);
const buyer = privateKeyToAccount(generatePrivateKey());
let tx = 0;

/** A seller app: bonded receipts, then a stand-in for the x402 payment middleware. */
function sellerApp(opts: { sign: boolean; status?: number }) {
  const seller = createBondedSeller({
    guaranteeId: '7',
    signer: signerKey,
    registry,
    responseSchema: {
      type: 'object',
      required: ['temp'],
      properties: { temp: { type: 'number' } },
    },
  });
  const app = new Hono();
  if (opts.sign) app.use(bondedHono(seller));
  app.use(async (c, next) => {
    await next();
    tx++;
    c.header(
      'PAYMENT-RESPONSE',
      encodePaymentResponseHeader({
        success: true,
        transaction: `0x${tx.toString(16).padStart(64, '0')}`,
        network: 'eip155:84532',
        payer: buyer.address,
        amount: '10000',
      }),
    );
  });
  app.post('/forecast', async (c) => {
    const { city } = await c.req.json<{ city: string }>();
    return c.json({ temp: city.length }, (opts.status ?? 200) as 200);
  });
  app.post('/bad', (c) => c.json({ wrong: true }));
  return app;
}

function api() {
  const uploads: unknown[][] = [];
  const apiFetch = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname === '/v1/guarantees') {
      return Promise.resolve(
        Response.json({
          guarantees: [{ id: 'g1', onchainId: '7', bonded: true }],
          contracts: { chainId: 84532, registry },
        }),
      );
    }
    if (url.pathname === '/v1/receipts') {
      const body = JSON.parse(init?.body as string) as { receipts: unknown[] };
      uploads.push(body.receipts);
      return Promise.resolve(
        Response.json({ ok: true, accepted: body.receipts.length, rejected: [] }),
      );
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  }) as typeof fetch;
  return { apiFetch, uploads };
}

describe('seller and buyer SDKs together', () => {
  it('countersigns the seller receipt and uploads a receipt the API accepts', async () => {
    const app = sellerApp({ sign: true });
    const { apiFetch, uploads } = api();
    const client = createBondedClient({
      account: buyer,
      fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
      apiUrl: 'https://api.test',
      apiFetch,
      flushIntervalMs: 60_000,
    });
    const res = await client.fetch('https://seller.test/forecast?units=c', {
      method: 'POST',
      body: JSON.stringify({ city: 'Lagos' }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(await res.json()).toEqual({ temp: 5 });
    expect(res.headers.get(RECEIPT_HEADER)).toBeTruthy();
    expect(client.pending()).toBe(1);
    expect(await client.flush()).toEqual({ accepted: 1, rejected: [] });

    const [r] = receiptSchema.array().parse(uploads[0]);
    if (!r) throw new Error('no receipt');
    expect(r).toMatchObject({ guaranteeId: '7', amount: '10000', status: 200, schemaOk: true });
    expect(r.provider?.signature).toBeTruthy();
    const check = await verifyReceipt(r, {
      domain: receiptDomain(84532, registry),
      providerSigner: signer.address,
    });
    expect(check).toEqual({ ok: true, providerSigned: true });
    await client.close();
  });

  it('makes a one-sided receipt when the seller does not sign', async () => {
    const app = sellerApp({ sign: false });
    const { apiFetch, uploads } = api();
    const client = createBondedClient({
      account: buyer,
      fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
      apiUrl: 'https://api.test',
      apiFetch,
      batchSize: 1,
    });
    await client.fetch('https://seller.test/forecast', { method: 'POST', body: '{"city":"Oslo"}' });
    await client.close();
    const [r] = receiptSchema.array().parse(uploads[0]);
    if (!r) throw new Error('no receipt');
    expect(r.provider).toBeNull();
    const check = await verifyReceipt(r, {
      domain: receiptDomain(84532, registry),
      providerSigner: signer.address,
    });
    expect(check).toEqual({ ok: true, providerSigned: false });
  });

  it('marks a response that breaks the declared format', async () => {
    const app = sellerApp({ sign: true });
    const res = await app.fetch(
      new Request('https://seller.test/bad', { method: 'POST', body: '{"city":"Rome"}' }),
    );
    const seller = createBondedSeller({ guaranteeId: '7', signer: signerKey, registry });
    expect(seller.health()).toMatchObject({ ok: true, guaranteeId: '7' });
    const header = res.headers.get(RECEIPT_HEADER) ?? '';
    const parsed = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as {
      schemaOk: boolean;
    };
    expect(parsed.schemaOk).toBe(false);
    const health = await app.fetch(new Request('https://seller.test/bonded/health'));
    expect(health.status).toBe(200);
  });
});
