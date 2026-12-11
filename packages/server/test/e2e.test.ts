/**
 * End to end: real servers (Express over HTTP, Hono, Fetch handler) protected by AetherPay,
 * paid by the AetherPay agent with a real secp256k1 key. The facilitator is in-process
 * but checks the EIP-712 signature, amount, recipient, expiry and nonce replay.
 */
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import { Hono } from 'hono';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { AetherPayError, PolicyDeniedError, createAgent } from '@aetherpay/agent';
import { createAetherPay, type AetherPay } from '../src/index.js';
import { aetherpayExpress } from '../src/express.js';
import { aetherpayHono } from '../src/hono.js';
import { withPayment } from '../src/fetch.js';
import { API_URL, MockApi, MockFacilitator, NETWORK, PAY_TO, splitFetch } from './helpers.js';

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const account = privateKeyToAccount(generatePrivateKey());

let facilitator: MockFacilitator;
let api: MockApi;

function makeAether(extra: Partial<Parameters<typeof createAetherPay>[0]> = {}): AetherPay {
  return createAetherPay({
    payTo: PAY_TO,
    networks: [NETWORK],
    facilitators: [{ id: 'mock', client: facilitator }],
    apiKey: 'ap_sk_test',
    apiUrl: API_URL,
    fetch: api.fetch,
    ...extra,
  });
}

function plainAether(): AetherPay {
  return createAetherPay({
    payTo: PAY_TO,
    networks: [NETWORK],
    facilitators: [{ id: 'mock', client: facilitator }],
  });
}

beforeEach(() => {
  facilitator = new MockFacilitator();
  api = new MockApi();
});

describe('Express (real HTTP)', () => {
  let server: Server;
  let base: string;
  let aether: AetherPay;
  let fac: MockFacilitator;
  let apiE: MockApi;

  beforeAll(async () => {
    fac = new MockFacilitator();
    apiE = new MockApi();
    aether = createAetherPay({
      payTo: PAY_TO,
      networks: [NETWORK],
      facilitators: [{ id: 'mock', client: fac }],
      apiKey: 'ap_sk_test',
      apiUrl: API_URL,
      fetch: apiE.fetch,
    });
    const app = express();
    app.use(
      aetherpayExpress(aether, { 'GET /weather': { price: '$0.01', description: 'Weather' } }),
    );
    app.get('/weather', (_req, res) => res.json({ temp: 21 }));
    app.get('/free', (_req, res) => res.json({ free: true }));
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => {
      server.close(() => {
        r();
      });
    });
  });

  it('answers 402 with USDC price, network and recipient', async () => {
    const res = await fetch(`${base}/weather`);
    expect(res.status).toBe(402);
    const required = decodePaymentRequiredHeader(res.headers.get('payment-required') ?? '');
    expect(required.accepts[0]).toMatchObject({
      scheme: 'exact',
      network: NETWORK,
      amount: '10000',
      payTo: PAY_TO,
    });
    expect(required.accepts[0]?.asset.toLowerCase()).toBe(USDC.toLowerCase());
  });

  it('lets free routes through', async () => {
    const res = await fetch(`${base}/free`);
    expect(res.status).toBe(200);
  });

  it('agent pays: 402 → sign → retry → 200 with receipt, events reported', async () => {
    const agent = createAgent({ evm: account });
    const { response, payment } = await agent.pay(`${base}/weather`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ temp: 21 });
    expect(payment).toMatchObject({
      network: NETWORK,
      amount: '10000',
      amountUsd: '0.01',
      payTo: PAY_TO,
      payer: account.address,
    });
    expect(payment?.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    expect(payment?.explorerUrl).toContain('sepolia.basescan.org/tx/');
    expect(fac.settled).toHaveLength(1);
    expect(fac.settled[0]).toMatchObject({ from: account.address, value: '10000' });

    await aether.flush();
    const events = apiE.calls.filter((c) => c.path === '/v1/events');
    const types = events.flatMap((c) =>
      (c.body as { events: Array<{ type: string }> }).events.map((e) => e.type),
    );
    expect(types).toEqual(expect.arrayContaining(['payment.verified', 'payment.settled']));
    expect(events[0]?.auth).toBe('Bearer ap_sk_test');
    const settled = events
      .flatMap((c) => (c.body as { events: Array<Record<string, unknown>> }).events)
      .find((e) => e.type === 'payment.settled');
    expect(settled).toMatchObject({
      facilitatorId: 'mock',
      payer: account.address,
      network: NETWORK,
    });
  });

  it('rejects a replayed payment header', async () => {
    let header: string | undefined;
    const spy: typeof fetch = async (input, init) => {
      const h = new Headers(init?.headers).get('payment-signature');
      if (h) header = h;
      return fetch(input, init);
    };
    const first = await createAgent({ evm: account, fetch: spy }).pay(`${base}/weather`);
    expect(first.response.status).toBe(200);
    const replay = await fetch(`${base}/weather`, {
      headers: { 'PAYMENT-SIGNATURE': header ?? '' },
    });
    expect(replay.status).toBe(402);
    expect(fac.settled.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Hono', () => {
  it('protects a route and settles once per call', async () => {
    const aether = makeAether();
    const app = new Hono();
    app.use(aetherpayHono(aether, { 'GET /joke': { price: '$0.005' } }));
    app.get('/joke', (c) => c.json({ joke: 'x402 walks into a bar' }));
    const agent = createAgent({
      evm: account,
      fetch: async (i, init) => app.fetch(new Request(i, init)),
    });
    const { response, payment } = await agent.pay('http://hono.local/joke');
    expect(response.status).toBe(200);
    expect(payment?.amountUsd).toBe('0.005');
    expect(facilitator.calls.settle).toBe(1);
  });
});

describe('Fetch handler (Next.js route handlers)', () => {
  it('settles after a successful handler', async () => {
    const aether = makeAether();
    const GET = withPayment(aether, { price: '$0.02' }, () => Response.json({ ok: true }));
    const agent = createAgent({ evm: account, fetch: (i, init) => GET(new Request(i, init)) });
    const { response, payment } = await agent.pay('http://next.local/api/data?x=1');
    expect(response.status).toBe(200);
    expect(response.headers.get('payment-response')).toBeTruthy();
    expect(response.headers.get('cache-control')).toContain('private');
    expect(payment?.amountUsd).toBe('0.02');
  });

  it('does not charge when the handler fails', async () => {
    const aether = makeAether();
    const GET = withPayment(aether, { price: '$0.02' }, () =>
      Response.json({ error: 'boom' }, { status: 500 }),
    );
    const agent = createAgent({ evm: account, fetch: (i, init) => GET(new Request(i, init)) });
    const { response, payment } = await agent.pay('http://next.local/api/data');
    expect(response.status).toBe(500);
    expect(payment).toBeNull();
    expect(facilitator.settled).toHaveLength(0);
  });

  it('does not charge when the handler throws', async () => {
    const aether = makeAether();
    const GET = withPayment(aether, { price: '$0.02' }, () => {
      throw new Error('kaboom');
    });
    const agent = createAgent({ evm: account, fetch: (i, init) => GET(new Request(i, init)) });
    await expect(agent.pay('http://next.local/api/data')).rejects.toThrow();
    expect(facilitator.settled).toHaveLength(0);
  });
});

describe('agent policies', () => {
  function handler(price = '$0.01') {
    const aether = plainAether();
    return withPayment(aether, { price }, () => Response.json({ ok: true }));
  }

  it('local per-request limit refuses before signing', async () => {
    const GET = handler('$0.01');
    const agent = createAgent({
      evm: account,
      policy: { limits: { perRequest: '0.005' } },
      fetch: (i, init) => GET(new Request(i, init)),
    });
    await expect(agent.pay('http://svc.local/x')).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(facilitator.calls.verify).toBe(0);
  });

  it('local daily budget counts earlier payments', async () => {
    const GET = handler('$0.01');
    const agent = createAgent({
      evm: account,
      policy: { limits: { daily: '0.02' } },
      fetch: (i, init) => GET(new Request(i, init)),
    });
    await agent.pay('http://svc.local/x');
    await agent.pay('http://svc.local/x');
    await expect(agent.pay('http://svc.local/x')).rejects.toMatchObject({
      code: 'DAILY_LIMIT',
      source: 'local',
    });
    expect(facilitator.settled).toHaveLength(2);
  });

  it('domain allow list', async () => {
    const GET = handler();
    const agent = createAgent({
      evm: account,
      policy: { allow: { domains: ['*.trusted.example'] } },
      fetch: (i, init) => GET(new Request(i, init)),
    });
    await expect(agent.pay('http://svc.local/x')).rejects.toMatchObject({
      code: 'DOMAIN_NOT_ALLOWED',
    });
    await expect(agent.pay('http://api.trusted.example/x')).resolves.toMatchObject({
      payment: { amountUsd: '0.01' },
    });
  });

  it('hard cap of $1 by default', async () => {
    const GET = handler('$2');
    const agent = createAgent({ evm: account, fetch: (i, init) => GET(new Request(i, init)) });
    await expect(agent.pay('http://svc.local/x')).rejects.toMatchObject({
      code: 'PER_REQUEST_LIMIT',
    });
    const uncapped = createAgent({
      evm: account,
      maxPerRequestUsd: '5',
      fetch: (i, init) => GET(new Request(i, init)),
    });
    await expect(uncapped.pay('http://svc.local/x')).resolves.toMatchObject({
      payment: { amountUsd: '2' },
    });
  });

  it('refuses unreplayable bodies and missing signers', async () => {
    expect(() => createAgent({})).toThrow(AetherPayError);
    const agent = createAgent({ evm: account, fetch: () => Promise.resolve(new Response('ok')) });
    await expect(
      agent.pay('http://svc.local/x', { method: 'POST', body: new ReadableStream() }),
    ).rejects.toMatchObject({ code: 'UNREPLAYABLE_BODY' });
    await expect(agent.pay('http://svc.local/x')).resolves.toMatchObject({ payment: null });
  });

  it('reports no compatible option when only other chains are offered', async () => {
    const aether = createAetherPay({
      payTo: { svm: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' },
      networks: ['solana-devnet'],
      facilitators: [
        { id: 'mock', client: new MockFacilitator(['solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1']) },
      ],
    });
    const GET = withPayment(aether, { price: '$0.01' }, () => Response.json({}));
    const agent = createAgent({ evm: account, fetch: (i, init) => GET(new Request(i, init)) });
    await expect(agent.pay('http://svc.local/x')).rejects.toMatchObject({
      code: 'NO_COMPATIBLE_PAYMENT_OPTION',
    });
  });
});

describe('agent with the AetherPay API (server-side authorization)', () => {
  function setup(opts: Partial<Parameters<typeof createAgent>[0]> = {}) {
    const aether = plainAether();
    const GET = withPayment(aether, { price: '$0.01' }, () => Response.json({ ok: true }));
    const agent = createAgent({
      evm: account,
      apiKey: 'ap_ak_test',
      apiUrl: API_URL,
      fetch: splitFetch(api, (i, init) => GET(new Request(i, init))),
      ...opts,
    });
    return agent;
  }

  it('authorizes, pays and reports settlement', async () => {
    const agent = setup();
    const { payment } = await agent.pay('http://svc.local/x');
    expect(payment?.authorizationId).toMatch(/^auth_/);
    expect(api.paths()).toEqual([
      '/v1/agent/authorize',
      `/v1/agent/payments/${payment?.authorizationId}/complete`,
    ]);
    const authorize = api.calls[0];
    expect(authorize?.auth).toBe('Bearer ap_ak_test');
    expect(authorize?.body).toMatchObject({
      network: NETWORK,
      amount: '10000',
      payTo: PAY_TO,
      url: 'http://svc.local/x',
    });
    expect(api.calls[1]?.body).toMatchObject({ status: 'settled', payer: account.address });
  });

  it('server denial stops the payment before signing', async () => {
    api.decide = () => ({ authorized: false, code: 'AGENT_PAUSED', reason: 'Agent is paused' });
    const agent = setup();
    await expect(agent.pay('http://svc.local/x')).rejects.toMatchObject({
      code: 'AGENT_PAUSED',
      source: 'server',
    });
    expect(facilitator.calls.verify).toBe(0);
  });

  it('fails closed when the API is unreachable (default)', async () => {
    api.down = true;
    const agent = setup();
    await expect(agent.pay('http://svc.local/x')).rejects.toMatchObject({
      code: 'API_UNREACHABLE',
    });
    expect(facilitator.calls.verify).toBe(0);
  });

  it('best-effort mode pays under the local policy when the API is down', async () => {
    api.down = true;
    const agent = setup({ serverAuthorization: 'best-effort' });
    await expect(agent.pay('http://svc.local/x')).resolves.toMatchObject({
      payment: { amountUsd: '0.01' },
    });
  });

  it('refuses insecure API URLs', () => {
    expect(() =>
      createAgent({ evm: account, apiKey: 'k', apiUrl: 'http://api.example.com' }),
    ).toThrow(/https/);
    expect(() => createAgent({ evm: account, apiKey: 'k' })).toThrow(/apiUrl/);
  });
});

describe('configuration', () => {
  it('validates payTo per network family and hosted mode', () => {
    expect(() => createAetherPay({ payTo: PAY_TO, networks: ['solana'] })).toThrow(/payTo/);
    expect(() => createAetherPay({ payTo: PAY_TO, hosted: true, apiUrl: API_URL })).toThrow(
      /apiKey/,
    );
    expect(() => createAetherPay({ payTo: PAY_TO, apiKey: 'ap_sk_x' })).toThrow(/apiUrl/);
    const hosted = createAetherPay({
      payTo: PAY_TO,
      hosted: true,
      apiKey: 'ap_sk_x',
      apiUrl: API_URL,
    });
    expect(hosted.router).toBeUndefined();
    const multi = createAetherPay({
      payTo: { evm: PAY_TO, svm: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' },
      networks: ['base', 'solana'],
    });
    const route = multi.toRoute({
      price: '$0.01',
      description: 'd',
      mimeType: 'application/json',
      maxTimeoutSeconds: 30,
    });
    expect(Array.isArray(route.accepts) && route.accepts.map((a) => a.network)).toEqual([
      'eip155:8453',
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    ]);
    const raw = {
      accepts: { scheme: 'exact', network: NETWORK, payTo: PAY_TO, price: '$1' },
    } as const;
    expect(multi.toRoute(raw)).toBe(raw);
    expect(Object.keys(multi.toRoutes({ 'GET /a': { price: 1 } }))).toEqual(['GET /a']);
  });
});
