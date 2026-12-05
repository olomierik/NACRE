import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { anonProvider } from '../src/modules/usage/provider-label.js';
import { windowStart } from '../src/modules/usage/routes.js';
import { bearer, buildTestApp, errorOf, resetDb, signToken } from './helpers.js';
import { createApiKey, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let upstream: MockUpstream;
let seeded: Awaited<ReturnType<typeof seedTestCatalog>>;
let userId: string;
let jwt: string;
let nk: { secret: string; id: string };

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog } = await buildTestApp());
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  seeded = await seedTestCatalog(db, upstream.url);
  userId = randomUUID();
  nk = await createApiKey(db, userId);
  jwt = await signToken({ sub: userId });
});
afterAll(async () => {
  await app.close();
  await upstream.close();
});

const get = (url: string, token = jwt) =>
  app.inject({ method: 'GET', url, headers: bearer(token) });

const chat = (model = 'test/echo', content = 'hello') =>
  app.inject({
    method: 'POST',
    url: '/v1/chat/completions',
    headers: bearer(nk.secret),
    payload: { model, messages: [{ role: 'user', content }] },
  });

interface CatalogModel {
  id: string;
  inputPriceMicrosPer1M: string;
  byokOnly: boolean;
  availableToYou: boolean;
  capabilities: { tools: boolean; vision: boolean; jsonMode: boolean };
  providers: { slug: string; name: string; platform: boolean; yourKey: string | null }[];
}

describe('GET /api/catalog', () => {
  it('lists active models with prices, capabilities and how the account can reach them', async () => {
    const res = await get('/api/catalog');
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: CatalogModel[]; aliases: { id: string; models: string[] }[] }>();
    const ids = body.data.map((m) => m.id);
    expect(ids).toEqual(['test/byok-only', 'test/echo', 'test/text-only']); // inactive hidden
    const echo = body.data.find((m) => m.id === 'test/echo');
    expect(echo).toMatchObject({
      inputPriceMicrosPer1M: '1000000',
      byokOnly: false,
      availableToYou: true,
      capabilities: { tools: true, vision: true, jsonMode: true },
    });
    expect(echo?.providers.map((p) => p.slug)).toEqual(['a', 'b']);
    const byok = body.data.find((m) => m.id === 'test/byok-only');
    expect(byok).toMatchObject({ byokOnly: true, availableToYou: false });
    expect(body.aliases).toEqual([{ id: 'auto-test', models: ['test/text-only', 'test/echo'] }]);
    // Upstream costs never leak to customers.
    expect(res.body).not.toMatch(/cost/i);
    expect(res.body).not.toContain('up-');
  });

  it('marks BYOK-only models available once the account has a key, and hides miners', async () => {
    await db.providerCredential.create({
      data: {
        accountId: userId,
        providerId: seeded.providers.c.id,
        keyCiphertext: new Uint8Array(8),
        createdByUserId: userId,
        wrappedDataKey: new Uint8Array(8),
        last4: '2222',
        status: 'valid',
      },
    });
    await db.provider.update({ where: { id: seeded.providers.b.id }, data: { kind: 'miner' } });
    catalog.invalidate();
    const body = (await get('/api/catalog')).json<{ data: CatalogModel[] }>();
    const byok = body.data.find((m) => m.id === 'test/byok-only');
    expect(byok).toMatchObject({ byokOnly: true, availableToYou: true });
    expect(byok?.providers[0]?.yourKey).toBe('valid');
    // A miner endpoint that never passed onboarding is neither routed nor listed.
    const echo = body.data.find((m) => m.id === 'test/echo');
    expect(echo?.providers.map((p) => p.slug)).not.toContain(anonProvider(seeded.providers.b.id));
    expect(JSON.stringify(body)).not.toContain(seeded.providers.b.slug.toUpperCase());
  });

  it('has a public version for visitors: list prices, nothing about any account', async () => {
    await db.providerCredential.create({
      data: {
        accountId: userId,
        providerId: seeded.providers.c.id,
        keyCiphertext: new Uint8Array(8),
        createdByUserId: userId,
        wrappedDataKey: new Uint8Array(8),
        last4: '2222',
        status: 'valid',
      },
    });
    catalog.invalidate();
    const res = await app.inject({ method: 'GET', url: '/api/catalog/public' });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: CatalogModel[]; aliases: { id: string }[] }>();
    expect(body.data.map((m) => m.id)).toEqual(['test/byok-only', 'test/echo', 'test/text-only']);
    expect(body.data.find((m) => m.id === 'test/echo')).toMatchObject({
      inputPriceMicrosPer1M: '1000000',
      availableToYou: true,
    });
    // Someone's own key does not make a BYOK-only model available to a visitor.
    const byok = body.data.find((m) => m.id === 'test/byok-only');
    expect(byok).toMatchObject({ byokOnly: true, availableToYou: false });
    expect(byok?.providers.every((p) => p.yourKey === null)).toBe(true);
    expect(body.aliases.map((a) => a.id)).toEqual(['auto-test']);
    expect(res.body).not.toMatch(/cost/i);
    expect(res.body).not.toContain('up-');
  });

  it('requires a signed-in user', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/catalog' })).statusCode).toBe(401);
    // An API key is not a dashboard session.
    expect((await get('/api/catalog', nk.secret)).statusCode).toBe(401);
  });
});

interface UsageBody {
  data: {
    range: string;
    bucketSeconds: number;
    totals: { requests: number; errors: number; spendMicros: string; latencyP50Ms: number | null };
    series: { t: string; requests: number; spendMicros: string }[];
    byModel: { model: string; requests: number; spendMicros: string }[];
    byKey: { key: { id: string; name: string; prefix: string | null }; requests: number }[];
    byProvider: {
      provider: { slug: string; name: string } | null;
      credential: string;
      requests: number;
    }[];
  };
}

describe('GET /api/usage', () => {
  it('aggregates real gateway traffic by time, model, key and provider', async () => {
    expect((await chat()).statusCode).toBe(200);
    expect((await chat('test/text-only')).statusCode).toBe(200);
    upstream.mode.set('a', 'fail-500');
    upstream.mode.set('b', 'fail-500');
    expect((await chat()).statusCode).toBe(502);

    const res = await get('/api/usage?range=24h');
    const { data } = res.json<UsageBody>();
    expect(data.range).toBe('24h');
    expect(data.bucketSeconds).toBe(3600);
    expect(data.series).toHaveLength(24);
    expect(data.totals.requests).toBe(3);
    expect(data.totals.errors).toBe(1);
    expect(BigInt(data.totals.spendMicros)).toBeGreaterThan(0n);
    expect(data.totals.latencyP50Ms).not.toBeNull();
    // The current hour holds everything.
    expect(data.series.at(-1)?.requests).toBe(3);
    expect(data.series.slice(0, -1).every((p) => p.requests === 0)).toBe(true);
    expect(data.byModel.map((m) => [m.model, m.requests]).sort()).toEqual([
      ['test/echo', 2],
      ['test/text-only', 1],
    ]);
    expect(data.byKey.map((k) => [k.key.id, k.key.name, k.requests])).toEqual([[nk.id, 'test', 3]]);
    const providers = data.byProvider.map((p) => [p.provider?.slug ?? null, p.credential]);
    expect(providers).toContainEqual(['a', 'platform']);
    expect(res.body).not.toMatch(/cost/i);
  });

  it('buckets by UTC day for 7d/30d and only counts this account inside the window', async () => {
    const other = randomUUID();
    await createApiKey(db, other);
    const now = Date.now();
    const event = (accountId: string, apiKeyId: string | null, daysAgo: number, price: bigint) =>
      db.usageEvent.create({
        data: {
          requestId: `req_${randomUUID()}`,
          accountId,
          apiKeyId,
          modelSlug: 'test/echo',
          credentialSource: 'platform',
          inputTokens: 10,
          outputTokens: 5,
          priceMicros: price,
          costMicros: price / 2n,
          status: 'success',
          createdAt: new Date(now - daysAgo * 86_400_000),
        },
      });
    await event(userId, nk.id, 0, 100n);
    await event(userId, null, 2, 200n); // playground
    await event(userId, nk.id, 10, 400n); // outside 7d, inside 30d
    await event(userId, nk.id, 40, 800n); // outside both
    await event(other, null, 0, 1_600n); // someone else

    const week = (await get('/api/usage?range=7d')).json<UsageBody>().data;
    expect(week.bucketSeconds).toBe(86_400);
    expect(week.series).toHaveLength(7);
    expect(week.series[0]?.t).toBe(windowStart('7d', now).toISOString());
    expect(week.totals).toMatchObject({ requests: 2, spendMicros: '300' });
    expect(week.series.at(-1)?.spendMicros).toBe('100');
    expect(week.series.at(-3)?.spendMicros).toBe('200');
    expect(week.byKey.map((k) => k.key.name).sort()).toEqual(['Playground', 'test']);

    const month = (await get('/api/usage?range=30d')).json<UsageBody>().data;
    expect(month.series).toHaveLength(30);
    expect(month.totals).toMatchObject({ requests: 3, spendMicros: '700' });
  });

  it('defaults to 7d and rejects unknown ranges', async () => {
    expect((await get('/api/usage')).json<UsageBody>().data.range).toBe('7d');
    expect(errorOf(await get('/api/usage?range=1y')).param).toBe('range');
  });
});

interface LogBody {
  data: {
    id: string;
    requestId: string;
    model: string;
    status: string;
    priceMicros: string;
    key: { id: string; name: string };
    provider: { slug: string } | null;
  }[];
  nextCursor: string | null;
}

describe('GET /api/usage/requests', () => {
  it('lists request metadata newest first, never prompts or costs', async () => {
    await chat('test/echo', 'SECRET-PROMPT-TEXT');
    const res = await get('/api/usage/requests');
    const body = res.json<LogBody>();
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      model: 'test/echo',
      status: 'success',
      key: { id: nk.id, name: 'test' },
      provider: { slug: 'a' },
    });
    expect(body.data[0]?.requestId).toMatch(/^req_/);
    expect(res.body).not.toContain('SECRET-PROMPT-TEXT');
    expect(res.body).not.toContain('echo(');
    expect(res.body).not.toMatch(/cost/i);
  });

  it('paginates and filters', async () => {
    const rows = Array.from({ length: 55 }, (_, i) => ({
      requestId: `req_${String(i).padStart(3, '0')}`,
      accountId: userId,
      apiKeyId: i % 5 === 0 ? null : nk.id,
      modelSlug: i % 2 === 0 ? 'test/echo' : 'test/text-only',
      credentialSource: 'platform' as const,
      status: i % 11 === 0 ? ('error' as const) : ('success' as const),
      createdAt: new Date(Date.now() - i * 1000),
    }));
    await db.usageEvent.createMany({ data: rows });

    const first = (await get('/api/usage/requests')).json<LogBody>();
    expect(first.data).toHaveLength(50);
    expect(first.data[0]?.requestId).toBe('req_000');
    const second = (
      await get(`/api/usage/requests?cursor=${first.nextCursor ?? ''}`)
    ).json<LogBody>();
    expect(second.data).toHaveLength(5);
    expect(second.nextCursor).toBeNull();

    const errors = (await get('/api/usage/requests?status=error')).json<LogBody>();
    expect(errors.data.map((r) => r.requestId)).toEqual([
      'req_000',
      'req_011',
      'req_022',
      'req_033',
      'req_044',
    ]);
    const text = (await get('/api/usage/requests?model=test/text-only')).json<LogBody>();
    expect(text.data.every((r) => r.model === 'test/text-only')).toBe(true);
    const pg = (await get('/api/usage/requests?key=playground')).json<LogBody>();
    expect(pg.data).toHaveLength(11);
    expect(pg.data.every((r) => r.key.name === 'Playground')).toBe(true);
    expect((await get('/api/usage/requests?key=nope')).statusCode).toBe(400);
  });

  it("never shows another account's requests", async () => {
    const other = randomUUID();
    const otherKey = await createApiKey(db, other);
    await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: bearer(otherKey.secret),
      payload: { model: 'test/echo', messages: [{ role: 'user', content: 'x' }] },
    });
    expect((await get('/api/usage/requests')).json<LogBody>().data).toHaveLength(0);
    expect((await get('/api/usage')).json<UsageBody>().data.totals.requests).toBe(0);
  });
});

describe('CORS for the dashboard', () => {
  it('allows every method the dashboard uses from the web origin, and no other origin', async () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/api/provider-keys/a',
        headers: {
          origin: 'http://localhost:3000',
          'access-control-request-method': method,
          'access-control-request-headers': 'authorization,content-type',
        },
      });
      expect(res.statusCode).toBe(204);
      expect(String(res.headers['access-control-allow-methods'])).toContain(method);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    }
    const evil = await app.inject({
      method: 'OPTIONS',
      url: '/api/provider-keys/a',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'PUT' },
    });
    // A fixed allowed origin is echoed regardless; browsers block the mismatch.
    expect(evil.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });
});

describe('POST /api/playground/chat/completions', () => {
  const play = (payload: object, token = jwt) =>
    app.inject({
      method: 'POST',
      url: '/api/playground/chat/completions',
      headers: bearer(token),
      payload,
    });

  it('runs through the gateway with the dashboard session and bills the account', async () => {
    const before = await db.ledgerEntry.aggregate({
      where: { accountId: userId },
      _sum: { amountMicros: true },
    });
    const res = await play({ model: 'test/echo', messages: [{ role: 'user', content: 'hi' }] });
    expect(res.statusCode).toBe(200);
    expect(
      res.json<{ choices: { message: { content: string } }[] }>().choices[0]?.message.content,
    ).toBe('echo(a): hi');
    const usage = await db.usageEvent.findFirstOrThrow({ where: { accountId: userId } });
    expect(usage).toMatchObject({
      apiKeyId: null,
      status: 'success',
      credentialSource: 'platform',
    });
    expect(usage.priceMicros).toBeGreaterThan(0n);
    const after = await db.ledgerEntry.aggregate({
      where: { accountId: userId },
      _sum: { amountMicros: true },
    });
    expect((after._sum.amountMicros ?? 0n) - (before._sum.amountMicros ?? 0n)).toBe(
      -usage.priceMicros,
    );
    const log = (await get('/api/usage/requests')).json<LogBody>();
    expect(log.data[0]?.key).toMatchObject({ id: 'playground', name: 'Playground' });
  });

  it('streams to the browser with CORS and rate-limit headers intact', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/playground/chat/completions',
      headers: { ...bearer(jwt), origin: 'http://localhost:3000' },
      payload: { model: 'test/echo', stream: true, messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(res.statusCode).toBe(200);
    // The stream bypasses Fastify's normal send; these used to be dropped.
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(res.headers['access-control-expose-headers']).toContain('x-request-id');
    expect(res.headers['x-ratelimit-limit-requests']).toBeDefined();
    expect(res.headers['x-request-id']).toMatch(/^req_/);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('data: [DONE]');
  });

  it('requires a session (not an API key), 2FA when enrolled, and credit', async () => {
    const msg = { model: 'test/echo', messages: [{ role: 'user', content: 'hi' }] };
    expect((await play(msg, nk.secret)).statusCode).toBe(401);
    const poor = randomUUID();
    await createApiKey(db, poor, { creditMicros: 0n });
    const res = await play(msg, await signToken({ sub: poor }));
    expect(res.statusCode).toBe(402);
    expect(errorOf(res).type).toBe('insufficient_quota');
    await db.$executeRaw`INSERT INTO auth.mfa_factors (user_id, status) VALUES (${userId}::uuid, 'verified')`;
    expect(errorOf(await play(msg)).code).toBe('mfa_required');
  });
});
