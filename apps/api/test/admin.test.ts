import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ledgerBalance } from '../src/billing/ledger.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import {
  bearer,
  buildTestApp,
  enrollVerifiedFactor,
  errorOf,
  resetDb,
  signToken,
} from './helpers.js';
import { createApiKey, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

const NEW_PLATFORM_KEY = 'sk-admin-set-SECRET-zzzz9999';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let upstream: MockUpstream;
let logs: string[];
let seeded: Awaited<ReturnType<typeof seedTestCatalog>>;
let admin: string; // aal2 token for an admin
let customerId: string;
let customerKey: string;
const bodies: string[] = [];

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog, logs } = await buildTestApp({
    captureLogs: true,
    envOverrides: { LOG_LEVEL: 'trace' },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  seeded = await seedTestCatalog(db, upstream.url);
  const adminId = randomUUID();
  await db.user.create({ data: { id: adminId, email: 'admin@nacre.test', role: 'admin' } });
  await db.account.create({ data: { id: adminId, ownerUserId: adminId, name: 'Personal' } });
  await enrollVerifiedFactor(db, adminId);
  admin = await signToken({ sub: adminId, email: 'admin@nacre.test', aal: 'aal2' });
  customerId = randomUUID();
  customerKey = (await createApiKey(db, customerId)).secret;
});
afterAll(async () => {
  // The platform key set through the console never appears in a response or log line.
  expect([...bodies, ...logs].join('\n')).not.toContain(NEW_PLATFORM_KEY);
  await app.close();
  await upstream.close();
});

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
  token = admin,
) {
  const res = await app.inject({
    method,
    url,
    headers: bearer(token),
    ...(payload ? { payload } : {}),
  });
  bodies.push(res.body);
  return res;
}
const chat = (model = 'test/echo') =>
  app.inject({
    method: 'POST',
    url: '/v1/chat/completions',
    headers: bearer(customerKey),
    payload: { model, messages: [{ role: 'user', content: 'hi' }] },
  });

describe('admin access', () => {
  it('requires the admin role and a 2FA session', async () => {
    const dev = await signToken({ sub: customerId, aal: 'aal2' });
    expect(errorOf(await call('GET', '/api/admin/overview', undefined, dev)).code).toBe(
      'admin_required',
    );
    const adminAal1 = await signToken({
      sub: (await db.user.findFirstOrThrow({ where: { role: 'admin' } })).id,
      aal: 'aal1',
    });
    expect(errorOf(await call('GET', '/api/admin/overview', undefined, adminAal1)).code).toBe(
      'admin_mfa_required',
    );
    expect((await app.inject({ method: 'GET', url: '/api/admin/overview' })).statusCode).toBe(401);
    expect((await call('GET', '/api/admin/overview')).statusCode).toBe(200);
  });
});

describe('catalogue management', () => {
  it('changes a price exactly, audits it, and the gateway charges the new price at once', async () => {
    const res = await call('PATCH', `/api/admin/models/${seeded.models.echo.id}`, {
      inputPricePer1M: '3.5',
      outputPricePer1M: '0.000001',
    });
    expect(res.statusCode).toBe(200);
    const m = await db.model.findUniqueOrThrow({ where: { id: seeded.models.echo.id } });
    expect(m.inputPriceMicrosPer1M).toBe(3_500_000n);
    expect(m.outputPriceMicrosPer1M).toBe(1n);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'admin.model.update' } });
    expect(log.meta).toMatchObject({ changes: { inputPricePer1M: '3.5' } });
    // No restart needed: the next request is priced from the database.
    expect((await chat()).statusCode).toBe(200);
    const usage = await db.usageEvent.findFirstOrThrow({ where: { accountId: customerId } });
    expect(usage.priceMicros).toBe(
      (BigInt(usage.inputTokens) * 3_500_000n + 999_999n) / 1_000_000n +
        (BigInt(usage.outputTokens) * 1n + 999_999n) / 1_000_000n,
    );
  });

  it('rejects inexact or negative prices', async () => {
    for (const bad of ['-1', '0.1234567', '1e2', 'abc']) {
      const res = await call('PATCH', `/api/admin/models/${seeded.models.echo.id}`, {
        inputPricePer1M: bad,
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('creates a model, routes it, aliases it, and flags below-cost routes', async () => {
    const created = await call('POST', '/api/admin/models', {
      slug: 'test/new-model',
      displayName: 'New model',
      vendor: 'test',
      contextLength: 8_000,
      maxOutputTokens: 1_000,
      inputPricePer1M: '0.10',
      outputPricePer1M: '0.20',
      active: true,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ data: { id: string } }>().data.id;
    expect(
      (
        await call('POST', '/api/admin/models', {
          slug: 'test/new-model',
          displayName: 'x',
          vendor: 'x',
          contextLength: 1,
          maxOutputTokens: 1,
          inputPricePer1M: '1',
          outputPricePer1M: '1',
        })
      ).statusCode,
    ).toBe(409);

    const route = await call('PUT', `/api/admin/models/${id}/routes/a`, {
      upstreamModelName: 'up-new',
      costInPer1M: '0.15', // above our 0.10 list price
      costOutPer1M: '0.05',
    });
    expect(route.statusCode).toBe(200);
    expect(
      (
        await call('PUT', '/api/admin/aliases/auto-new', {
          models: ['test/new-model', 'test/echo'],
        })
      ).statusCode,
    ).toBe(200);
    expect(
      errorOf(await call('PUT', '/api/admin/aliases/auto-bad', { models: ['nope/missing'] })).param,
    ).toBe('models');

    const list = (await call('GET', '/api/admin/models')).json<{
      data: { slug: string; routes: { providerSlug: string; belowCost: boolean }[] }[];
      aliases: { alias: string; models: string[] }[];
    }>();
    const m = list.data.find((x) => x.slug === 'test/new-model');
    expect(m?.routes).toEqual([expect.objectContaining({ providerSlug: 'a', belowCost: true })]);
    expect(list.aliases).toContainEqual(
      expect.objectContaining({ alias: 'auto-new', models: ['test/new-model', 'test/echo'] }),
    );

    // Callable through the gateway straight away.
    expect((await chat('test/new-model')).statusCode).toBe(200);
    expect((await chat('auto-new')).statusCode).toBe(200);
    expect((await call('DELETE', '/api/admin/aliases/auto-new')).statusCode).toBe(200);
    expect((await chat('auto-new')).statusCode).toBe(404);
  });

  it('manages providers: resale, status and platform keys (never echoed)', async () => {
    // Pausing a provider takes it out of routing immediately.
    expect((await call('PATCH', '/api/admin/providers/a', { status: 'paused' })).statusCode).toBe(
      200,
    );
    expect((await chat()).headers['x-nacre-provider']).toBeDefined();
    expect(upstream.calls.every((c) => c.provider !== 'a')).toBe(true);

    const set = await call('PUT', '/api/admin/providers/c/key', { apiKey: NEW_PLATFORM_KEY });
    expect(set.json()).toEqual({ data: { slug: 'c', platformKeyLast4: '9999' } });
    // Still not resellable until resale is switched on.
    expect((await chat('test/byok-only')).statusCode).toBe(403);
    await call('PATCH', '/api/admin/providers/c', { resaleAllowed: true });
    const res = await chat('test/byok-only');
    expect(res.statusCode).toBe(200);
    expect(upstream.calls.at(-1)).toMatchObject({
      provider: 'c',
      authorization: `Bearer ${NEW_PLATFORM_KEY}`,
    });

    const providers = await call('GET', '/api/admin/providers');
    expect(providers.body).not.toContain(NEW_PLATFORM_KEY);
    expect(
      providers
        .json<{ data: { slug: string; platformKeyLast4: string | null }[] }>()
        .data.find((p) => p.slug === 'c')?.platformKeyLast4,
    ).toBe('9999');
    const audit = await db.auditLog.findMany({
      where: { action: { startsWith: 'admin.provider' } },
    });
    expect(JSON.stringify(audit)).not.toContain(NEW_PLATFORM_KEY);

    // Resale still on but no key: a misconfigured provider, not a customer error.
    await call('DELETE', '/api/admin/providers/c/key');
    expect(errorOf(await chat('test/byok-only')).code).toBe('no_provider_available');
  });

  it('creates providers and validates input', async () => {
    const res = await call('POST', '/api/admin/providers', {
      slug: 'newco',
      name: 'NewCo',
      adapter: 'openai_compat',
      baseUrl: 'https://api.newco.example/v1',
    });
    expect(res.statusCode).toBe(201);
    const p = await db.provider.findUniqueOrThrow({ where: { slug: 'newco' } });
    expect(p.resaleAllowed).toBe(false); // off until reviewed
    expect(
      (
        await call('POST', '/api/admin/providers', {
          slug: 'newco',
          name: 'x',
          adapter: 'gemini',
          baseUrl: 'https://x.example',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await call('POST', '/api/admin/providers', {
          slug: 'Bad Slug',
          name: 'x',
          adapter: 'gemini',
          baseUrl: 'https://x.example',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await call('PATCH', '/api/admin/providers/a', { platformKeyLast4: '1234' })).statusCode,
    ).toBe(400);
  });
});

describe('account management', () => {
  it('finds accounts by email and shows balances without leaking key hashes', async () => {
    const list = await call('GET', `/api/admin/accounts?q=${customerId.slice(0, 8)}`);
    const rows = list.json<{ data: { id: string; balanceMicros: string; ownerEmail: string }[] }>()
      .data;
    expect(rows).toEqual([expect.objectContaining({ id: customerId, balanceMicros: '10000000' })]);
    const detail = await call('GET', `/api/admin/accounts/${customerId}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json<{ data: { keys: { prefix: string }[] } }>().data.keys).toHaveLength(1);
    expect(detail.body).not.toMatch(/"hash"/);
    expect((await call('GET', `/api/admin/accounts/${randomUUID()}`)).statusCode).toBe(404);
  });

  it('adjusts credit through the ledger exactly once per idempotency key', async () => {
    const key = randomUUID();
    const first = await call('POST', `/api/admin/accounts/${customerId}/adjustments`, {
      amountUsd: '-2.50',
      reason: 'Goodwill correction',
      idempotencyKey: key,
    });
    expect(first.statusCode).toBe(201);
    const again = await call('POST', `/api/admin/accounts/${customerId}/adjustments`, {
      amountUsd: '-2.50',
      reason: 'Goodwill correction',
      idempotencyKey: key,
    });
    expect(again.statusCode).toBe(200);
    expect(again.json<{ data: { created: boolean } }>().data.created).toBe(false);
    expect(await ledgerBalance(db, customerId)).toBe(7_500_000n);
    expect(await db.auditLog.count({ where: { action: 'admin.account.adjust_credit' } })).toBe(1);
    expect(
      (
        await call('POST', `/api/admin/accounts/${customerId}/adjustments`, {
          amountUsd: '0',
          reason: 'x y z',
          idempotencyKey: randomUUID(),
        })
      ).statusCode,
    ).toBe(400);
  });

  it('suspends an account so its API keys stop working at once, then reactivates it', async () => {
    expect((await chat()).statusCode).toBe(200); // warms the API-key cache
    const res = await call('POST', `/api/admin/accounts/${customerId}/status`, {
      status: 'suspended',
      reason: 'Abuse report #12',
    });
    expect(res.statusCode).toBe(200);
    const blocked = await chat();
    expect(blocked.statusCode).toBe(403);
    expect(errorOf(blocked).code).toBe('account_suspended');
    await call('POST', `/api/admin/accounts/${customerId}/status`, {
      status: 'active',
      reason: 'Resolved',
    });
    expect((await chat()).statusCode).toBe(200);
    const audit = (await call('GET', `/api/admin/audit?accountId=${customerId}`)).json<{
      data: { action: string; actor: string | null }[];
    }>().data;
    expect(audit.map((a) => a.action)).toEqual([
      'admin.account.reactivate',
      'admin.account.suspend',
    ]);
    expect(audit[0]?.actor).toBe('admin@nacre.test');
  });

  it('reports 24h revenue, cost and margin in the overview', async () => {
    await chat();
    const o = (await call('GET', '/api/admin/overview')).json<{
      data: {
        last24h: {
          requests: number;
          revenueMicros: string;
          costMicros: string;
          grossMarginMicros: string;
        };
        providers: { slug: string; requests24h: number }[];
      };
    }>().data;
    expect(o.last24h.requests).toBe(1);
    expect(BigInt(o.last24h.grossMarginMicros)).toBe(
      BigInt(o.last24h.revenueMicros) - BigInt(o.last24h.costMicros),
    );
    expect(o.providers.find((p) => p.slug === 'a')?.requests24h).toBe(1);
  });
});
