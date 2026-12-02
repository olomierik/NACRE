import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
  type Notification,
} from './helpers.js';
import { createApiKey, PLATFORM_KEYS, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

// Test catalogue (inference-fixtures): test/echo on a (cheaper) + b, both resellable with
// platform keys; test/byok-only only on c, whose resale is disabled and has no platform key.
const USER_KEY_B = 'sk-user-B-SECRET-bbbbbbbb1111';
const USER_KEY_C = 'sk-user-C-SECRET-cccccccc2222';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let logs: string[];
let notifications: Notification[];
let upstream: MockUpstream;
let userId: string;
let jwt: string;
let nk: string;
const bodies: string[] = [];

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog, logs, notifications } = await buildTestApp({
    captureLogs: true,
    envOverrides: { LOG_LEVEL: 'trace', BYOK_FEE_BPS_FREE: '1000' },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  notifications.length = 0;
  await seedTestCatalog(db, upstream.url);
  userId = randomUUID();
  nk = (await createApiKey(db, userId)).secret;
  jwt = await signToken({ sub: userId });
});
afterAll(async () => {
  // Acceptance check: no user key in any response body or log line, across every test.
  const everything = [...bodies, ...logs].join('\n');
  expect(everything.length).toBeGreaterThan(0);
  for (const secret of [USER_KEY_B, USER_KEY_C]) expect(everything).not.toContain(secret);
  await app.close();
  await upstream.close();
});

async function call(
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'PATCH',
  url: string,
  payload?: unknown,
  token = jwt,
) {
  const res = await app.inject({
    method,
    url,
    headers: bearer(token),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  bodies.push(res.body);
  return res;
}
const putKey = (slug: string, apiKey: string) =>
  call('PUT', `/api/provider-keys/${slug}`, { apiKey });
async function chat(model: string, extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/chat/completions',
    headers: bearer(nk),
    payload: { model, messages: [{ role: 'user', content: 'hello' }], ...extra },
  });
  bodies.push(res.body);
  return res;
}
const chatCalls = () => upstream.calls.filter((c) => c.body.path !== 'models');
const content = (res: { body: string }) =>
  (JSON.parse(res.body) as { choices: { message: { content: string } }[] }).choices[0]?.message
    .content;

describe('provider keys API', () => {
  it('lists providers that accept keys, with resale status', async () => {
    const res = await call('GET', '/api/providers');
    expect(res.json<{ data: { slug: string; resaleAllowed: boolean }[] }>().data).toEqual([
      { slug: 'a', name: 'A', resaleAllowed: true },
      { slug: 'b', name: 'B', resaleAllowed: true },
      { slug: 'c', name: 'C', resaleAllowed: false },
    ]);
  });

  it('tests a key with the provider before saving, and returns only the last 4', async () => {
    const res = await putKey('c', USER_KEY_C);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      data: { provider: { slug: 'c' }, last4: '2222', status: 'valid' },
    });
    expect(upstream.calls[0]).toMatchObject({
      provider: 'c',
      authorization: USER_KEY_C,
      body: { path: 'models' },
    });

    const row = await db.providerCredential.findFirstOrThrow();
    expect(Buffer.from(row.keyCiphertext).toString('latin1')).not.toContain('SECRET');
    const list = await call('GET', '/api/provider-keys');
    expect(list.json<{ data: unknown[] }>().data).toHaveLength(1);
    const audits = await db.auditLog.findMany();
    expect(audits.map((a) => a.action)).toEqual(['provider_key.create']);
  });

  it('refuses a key the provider rejects, and does not save it', async () => {
    const res = await putKey('c', 'sk-user-REJECT-ME-000000');
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toMatchObject({ code: 'provider_key_rejected', param: 'apiKey' });
    expect(res.body).not.toContain('REJECT-ME');
    expect(await db.providerCredential.count()).toBe(0);
  });

  it('reports a provider it cannot reach instead of saving an unverified key', async () => {
    upstream.mode.set('c', 'fail-500');
    const res = await putKey('c', USER_KEY_C);
    expect(res.statusCode).toBe(502);
    expect(errorOf(res).code).toBe('provider_key_unverified');
    expect(await db.providerCredential.count()).toBe(0);
  });

  it('rotates, re-tests and deletes keys, auditing each step', async () => {
    await putKey('c', USER_KEY_C);
    const rotated = await putKey('c', 'sk-user-C-ROTATED-dddd3333');
    expect(rotated.statusCode).toBe(200);
    expect(rotated.json()).toMatchObject({ data: { last4: '3333' } });

    upstream.mode.set('c', 'auth-401');
    const bad = await call('POST', '/api/provider-keys/c/test');
    expect(bad.json()).toMatchObject({
      data: { status: 'invalid', lastError: 'C rejected this key.' },
    });
    upstream.mode.delete('c');
    const good = await call('POST', '/api/provider-keys/c/test');
    expect(good.json()).toMatchObject({ data: { status: 'valid', lastError: null } });

    expect((await call('DELETE', '/api/provider-keys/c')).json()).toEqual({ deleted: true });
    expect((await call('DELETE', '/api/provider-keys/c')).statusCode).toBe(404);
    expect((await call('POST', '/api/provider-keys/c/test')).statusCode).toBe(404);
    const actions = (await db.auditLog.findMany({ orderBy: { createdAt: 'asc' } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(['provider_key.create', 'provider_key.rotate', 'provider_key.delete']);
  });

  it('validates input and requires auth + 2FA when enrolled', async () => {
    expect(errorOf(await putKey('c', 'has spaces in it')).param).toBe('apiKey');
    expect(errorOf(await putKey('nope', USER_KEY_C)).code).toBe('provider_not_found');
    const anon = await app.inject({ method: 'GET', url: '/api/provider-keys' });
    expect(anon.statusCode).toBe(401);
    await enrollVerifiedFactor(db, userId);
    expect(
      (
        await call(
          'GET',
          '/api/provider-keys',
          undefined,
          await signToken({ sub: userId, aal: 'aal1' }),
        )
      ).statusCode,
    ).toBe(403);
  });
});

describe('routing settings API', () => {
  it('returns defaults and saves changes', async () => {
    expect((await call('GET', '/api/settings/routing')).json()).toEqual({
      data: {
        byokPolicy: 'byok_first',
        allowPlatformFallback: false,
        allowModelFallback: false,
        plan: 'free',
      },
    });
    const res = await call('PATCH', '/api/settings/routing', {
      byokPolicy: 'byok_only',
      allowPlatformFallback: true,
    });
    expect(res.json()).toMatchObject({
      data: { byokPolicy: 'byok_only', allowPlatformFallback: true },
    });
    expect(errorOf(await call('PATCH', '/api/settings/routing', { plan: 'team' })).type).toBe(
      'invalid_request_error',
    );
    expect(
      errorOf(await call('PATCH', '/api/settings/routing', { byokPolicy: 'sometimes' })).param,
    ).toBe('byokPolicy');
  });
});

describe('BYOK in the inference gateway', () => {
  it('makes a resale-disabled provider reachable only with the account key', async () => {
    const before = await chat('test/byok-only');
    expect(before.statusCode).toBe(403);
    expect(errorOf(before).code).toBe('byok_required');
    expect(chatCalls()).toHaveLength(0);
    const models = async () =>
      (await app.inject({ method: 'GET', url: '/v1/models', headers: bearer(nk) }))
        .json<{ data: { id: string }[] }>()
        .data.map((m) => m.id);
    expect(await models()).not.toContain('test/byok-only');

    await putKey('c', USER_KEY_C);
    const after = await chat('test/byok-only');
    expect(after.statusCode).toBe(200);
    expect(content(after)).toBe('echo(c): hello');
    expect(chatCalls()[0]?.authorization).toBe(`Bearer ${USER_KEY_C}`);
    expect(await models()).toContain('test/byok-only');
  });

  it('prefers the account key over a cheaper platform route', async () => {
    await putKey('b', USER_KEY_B);
    upstream.reset();
    const res = await chat('test/echo');
    expect(content(res)).toBe('echo(b): hello');
    expect(chatCalls().map((c) => [c.provider, c.authorization])).toEqual([
      ['b', `Bearer ${USER_KEY_B}`],
    ]);
  });

  it('never falls back to a paid platform key unless the account opted in', async () => {
    await putKey('b', USER_KEY_B);
    upstream.reset();
    upstream.mode.set('b', 'fail-500');
    const blocked = await chat('test/echo');
    expect(blocked.statusCode).toBe(502);
    expect(chatCalls().map((c) => c.provider)).toEqual(['b']);

    await call('PATCH', '/api/settings/routing', { allowPlatformFallback: true });
    upstream.reset();
    upstream.mode.set('b', 'fail-500');
    const allowed = await chat('test/echo');
    expect(content(allowed)).toBe('echo(a): hello');
    expect(chatCalls().map((c) => [c.provider, c.authorization])).toEqual([
      ['b', `Bearer ${USER_KEY_B}`],
      ['a', `Bearer ${PLATFORM_KEYS.a}`],
    ]);
  });

  it('marks a rejected key invalid, notifies the owner and stops using it', async () => {
    await putKey('b', USER_KEY_B);
    upstream.reset();
    upstream.mode.set('b', 'auth-401');
    const res = await chat('test/echo');
    expect(res.statusCode).toBe(403);
    expect(errorOf(res)).toMatchObject({ type: 'permission_error', code: 'provider_key_invalid' });
    expect(errorOf(res).message).toContain('B');
    expect(chatCalls().map((c) => c.provider)).toEqual(['b']); // no platform fallback

    expect(await db.providerCredential.findFirstOrThrow()).toMatchObject({
      status: 'invalid',
      lastError: 'B rejected this key.',
    });
    expect(notifications).toEqual([
      expect.objectContaining({ accountId: userId, providerName: 'B', last4: '1111' }),
    ]);
    expect(await db.auditLog.count({ where: { action: 'provider_key.invalidated' } })).toBe(1);

    // Later requests fail fast without calling the provider.
    upstream.reset();
    const again = await chat('test/echo');
    expect(errorOf(again).code).toBe('provider_key_invalid');
    expect(chatCalls()).toHaveLength(0);

    // Streaming requests too.
    expect((await chat('test/echo', { stream: true })).statusCode).toBe(403);
  });

  it('does not penalise the provider for a customer key problem', async () => {
    await putKey('b', USER_KEY_B);
    upstream.mode.set('b', 'auth-401');
    for (let i = 0; i < 3; i++) await chat('test/echo');
    const keys = await redis.keys('stats:*');
    for (const k of keys) {
      const v = JSON.parse((await redis.get(k.replace(/^test:[^:]+:/, ''))) ?? '{}') as {
        circuit?: { windowFailures: number };
      };
      expect(v.circuit?.windowFailures ?? 0).toBe(0);
    }
  });

  it('honours byok_only and platform_only', async () => {
    await call('PATCH', '/api/settings/routing', { byokPolicy: 'byok_only' });
    const noKeys = await chat('test/echo');
    expect(noKeys.statusCode).toBe(403);
    expect(errorOf(noKeys).code).toBe('byok_required');

    await putKey('c', USER_KEY_C);
    await call('PATCH', '/api/settings/routing', { byokPolicy: 'platform_only' });
    expect(errorOf(await chat('test/byok-only')).code).toBe('byok_required');
    await putKey('b', USER_KEY_B);
    upstream.reset();
    expect(content(await chat('test/echo'))).toBe('echo(a): hello');
    expect(chatCalls()[0]?.authorization).toBe(`Bearer ${PLATFORM_KEYS.a}`);
  });

  it('meters BYOK usage as a platform fee, with no upstream cost', async () => {
    await putKey('c', USER_KEY_C);
    logs.length = 0;
    await chat('test/byok-only');
    const line = logs.find((l) => l.includes('"msg":"inference usage"')) ?? '';
    const entry = JSON.parse(line) as Record<string, unknown>;
    // 11 in × $1/1M + 5 out × $2/1M = 21 µ$ equivalent; free plan fee 10 % → 2.1 → 3 µ$.
    expect(entry).toMatchObject({
      credentialSource: 'byok',
      equivalentValueMicros: '21',
      platformFeeMicros: '3',
      priceMicros: '3',
      costMicros: '0',
      plan: 'free',
    });
  });

  it('never returns a key the upstream echoed back in an error', async () => {
    await putKey('b', USER_KEY_B);
    await call('PATCH', '/api/settings/routing', { allowPlatformFallback: true });
    upstream.mode.set('b', 'auth-401');
    upstream.mode.set('a', 'fail-500');
    const res = await chat('test/echo');
    expect(res.body).not.toContain(USER_KEY_B);
    expect(res.body).not.toContain('SECRET');
  });
});
