import type { AddressInfo } from 'node:net';
import {
  receiptDomain,
  PROVIDER_RECEIPT_TYPES,
  providerReceiptMessage,
  requestHash,
} from '@aetherpay/core';
import { encodePaymentResponseHeader } from '@x402/core/http';
import express from 'express';
import { recoverTypedDataAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bondedExpress } from '../src/express.js';
import {
  createBondedSeller,
  decodeReceiptHeader,
  RECEIPT_HEADER,
  REQUEST_HASH_HEADER,
} from '../src/index.js';

const registry: Hex = `0x${'11'.repeat(20)}`;
const key = generatePrivateKey();
const tx: Hex = `0x${'ab'.repeat(32)}`;
let url = '';
let close: () => void = () => undefined;

beforeAll(async () => {
  const seller = createBondedSeller({ guaranteeId: 3n, signer: key, registry });
  const app = express();
  app.use(bondedExpress(seller));
  // Stand-in for the x402 middleware: settles, then sets PAYMENT-RESPONSE before the body goes out.
  app.use((_req, res, next) => {
    res.setHeader(
      'PAYMENT-RESPONSE',
      encodePaymentResponseHeader({
        success: true,
        transaction: tx,
        network: 'eip155:84532',
        amount: '5000',
      }),
    );
    next();
  });
  app.get('/quote', (_req, res) => {
    res.json({ price: 42 });
  });
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
      close = () => server.close();
      resolve();
    });
  });
});
afterAll(() => {
  close();
});

describe('Express adapter', () => {
  it('signs paid responses with the guarantee key', async () => {
    const hash = requestHash('GET', '/quote?x=1');
    const res = await fetch(`${url}/quote?x=1`, { headers: { [REQUEST_HASH_HEADER]: hash } });
    expect(await res.json()).toEqual({ price: 42 });
    const r = decodeReceiptHeader(res.headers.get(RECEIPT_HEADER) ?? '') as {
      signature: Hex;
      guaranteeId: string;
      requestHash: string;
      paymentTx: string;
      amount: string;
      status: number;
      schemaOk: boolean;
      servedAt: number;
      serverMs: number;
    };
    expect(r).toMatchObject({
      guaranteeId: '3',
      requestHash: hash,
      paymentTx: tx,
      amount: '5000',
      status: 200,
      schemaOk: true,
    });
    const { signature, ...body } = r;
    const signer = await recoverTypedDataAddress({
      domain: receiptDomain(84532, registry),
      types: PROVIDER_RECEIPT_TYPES,
      primaryType: 'ProviderReceipt',
      message: providerReceiptMessage({
        ...body,
        requestHash: body.requestHash,
        paymentTx: body.paymentTx,
      }),
      signature,
    });
    expect(signer).toBe(privateKeyToAccount(key).address);
  });

  it('answers the health check without payment', async () => {
    const res = await fetch(`${url}/bonded/health`);
    expect(await res.json()).toMatchObject({ ok: true, guaranteeId: '3' });
    expect(res.headers.get(RECEIPT_HEADER)).toBeNull();
  });
});
