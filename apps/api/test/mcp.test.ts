import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  normalizeManifest,
  ServiceDirectory,
  type DirectorySource,
} from '../src/services/directory.js';
import { FacilitatorRegistry } from '../src/services/facilitators.js';
import { createFixture, db, ENCRYPTION_KEY, logger, resetDb } from './helpers.js';

const SOURCE: DirectorySource = {
  id: 'svc',
  manifest: 'https://svc.test/.well-known/x402',
  docs: 'https://svc.test/docs',
  note: 'test',
};

// Shape of a real x402 v2 manifest (trimmed from offrouter.org/.well-known/x402).
const MANIFEST = {
  x402Version: 2,
  name: 'Svc',
  mode: 'live',
  endpoints: [
    {
      path: '/v1/chat/completions',
      method: 'POST',
      amount_semantics: 'per_request_ceiling',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:8453',
          asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          amount: '1000',
          payTo: '0x83729882916358BA0136999eD05F64F63E7CE0bb',
        },
        {
          // A network AetherPay agents do not pay on: dropped.
          scheme: 'exact',
          network: 'eip155:5042',
          asset: '0x3600000000000000000000000000000000000000',
          amount: '1',
          payTo: '0x83729882916358BA0136999eD05F64F63E7CE0bb',
        },
      ],
    },
    { path: '/v1/only-elsewhere', method: 'GET', accepts: [] },
  ],
};

describe('service directory', () => {
  it('keeps only USDC payment options on networks agents pay on', () => {
    const s = normalizeManifest(SOURCE, MANIFEST, new Date(0));
    expect(s?.live).toBe(true);
    expect(s?.endpoints).toEqual([
      {
        url: 'https://svc.test/v1/chat/completions',
        method: 'POST',
        type: null,
        pricing: 'per_request_ceiling',
        prices: [
          {
            network: 'eip155:8453',
            networkName: 'Base',
            usd: '0.001',
            amount: '1000',
            asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          },
        ],
      },
    ]);
  });

  it('rejects a malformed manifest and keeps the last good copy on failure', async () => {
    expect(normalizeManifest(SOURCE, { nope: 1 }, new Date())).toBeNull();
    let fail = false;
    const dir = new ServiceDirectory({
      sources: [SOURCE],
      ttlMs: 0,
      fetchImpl: () =>
        fail
          ? Promise.reject(new Error('down'))
          : Promise.resolve(new Response(JSON.stringify(MANIFEST))),
    });
    expect(await dir.list()).toHaveLength(1);
    fail = true;
    expect(await dir.list()).toHaveLength(1);
  });
});

describe('remote MCP endpoint', () => {
  const directory = new ServiceDirectory({
    sources: [SOURCE],
    fetchImpl: () => Promise.resolve(new Response(JSON.stringify(MANIFEST))),
  });
  const app = createApp({
    prisma: db(),
    logger,
    registry: new FacilitatorRegistry({
      prisma: db(),
      encryptionKey: ENCRYPTION_KEY,
      logger,
      defaults: [],
    }),
    authorizationTtlSeconds: 600,
    rateLimitPerSecond: 10_000,
    directory,
  });
  let id = 0;
  const rpc = async (method: string, params: Record<string, unknown>, key?: string) => {
    const res = await app.fetch(
      new Request('http://api.test/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      }),
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { result?: Record<string, unknown>; error?: unknown };
  };
  const names = async (key?: string) => {
    const r = await rpc('tools/list', {}, key);
    return ((r.result?.tools ?? []) as { name: string }[]).map((t) => t.name);
  };

  beforeEach(resetDb);
  afterAll(async () => {
    await db().$disconnect();
  });

  it('serves the public tools without a key and the agent tools with one', async () => {
    const init = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.result?.serverInfo).toMatchObject({ name: 'privex' });

    const anon = await names();
    expect(anon).toEqual(
      expect.arrayContaining(['x402_services', 'guarantee_lookup', 'claim_status']),
    );
    expect(anon).not.toContain('backtest');
    expect(anon).not.toContain('budget');

    const { agentKey } = await createFixture();
    const authed = await names(agentKey);
    expect(authed).toEqual(expect.arrayContaining(['x402_services', 'budget', 'vaults_list']));
    expect(authed).not.toContain('order_place');

    const call = await rpc('tools/call', { name: 'budget', arguments: {} }, agentKey);
    expect(JSON.stringify(call.result)).not.toContain('isError":true');
  });

  it('lists payable services through the tool', async () => {
    const r = await rpc('tools/call', { name: 'x402_services', arguments: {} });
    expect(JSON.stringify(r.result)).toContain(
      'POST https://svc.test/v1/chat/completions from $0.001 on Base',
    );
  });

  it('answers GET with 405', async () => {
    const res = await app.fetch(new Request('http://api.test/mcp'));
    expect(res.status).toBe(405);
  });
});
