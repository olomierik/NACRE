import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/lib/db.js';
import { encodeMasterKey } from '../src/lib/crypto/master-key.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { createMinerScheduler } from '../src/modules/miners/scheduler.js';
import {
  healthCheckEndpoint,
  loadEndpoint,
  spotCheckEndpoint,
  type MinerServiceDeps,
} from '../src/modules/miners/service.js';
import { SPOT_CHECK_SUITE } from '../src/modules/miners/suite.js';
import {
  bearer,
  buildTestApp,
  errorOf,
  resetDb,
  signToken,
  TEST_MASTER_KEY_B64,
  type Notification,
} from './helpers.js';
import { startFakeVllm } from './fake-vllm.js';
import { createApiKey, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

const SERVED = 'pearl-ai/Test-8B-Instruct-pearl';
// Public BIP-86 test vector address on regtest (packages/wallet-core vectors).
const PAYOUT = 'rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let logs: string[];
let notifications: Notification[];
let upstream: MockUpstream;
let vllm: Awaited<ReturnType<typeof startFakeVllm>>;
let userId: string;
let jwt: string;
let jwtAal1: string;
const keysSeen: string[] = [];
const bodies: string[] = [];
let service: MinerServiceDeps;

beforeAll(async () => {
  upstream = await startMockUpstream();
  vllm = await startFakeVllm(SERVED);
  ({ app, db, redis, catalog, logs, notifications } = await buildTestApp({
    captureLogs: true,
    envOverrides: { LOG_LEVEL: 'trace', MINER_ALLOW_PRIVATE_URLS: 'true' },
  }));
  service = { db, masterKey: encodeMasterKey(TEST_MASTER_KEY_B64), allowPrivate: true };
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  vllm.reset();
  await seedTestCatalog(db, upstream.url);
  await db.model.update({ where: { slug: 'test/echo' }, data: { minerModelName: SERVED } });
  userId = randomUUID();
  jwt = await signToken({ sub: userId, aal: 'aal2' });
  jwtAal1 = await signToken({ sub: userId });
});
afterAll(async () => {
  // The endpoint key leaves the server only in the add/rotate responses.
  const everything = [...logs, ...bodies].join('\n');
  for (const k of keysSeen) expect(everything).not.toContain(k);
  await app.close();
  await upstream.close();
  await vllm.close();
});

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  token = jwt,
  payload?: unknown,
) {
  const res = await app.inject({
    method,
    url,
    headers: bearer(token),
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return res;
}
/** Responses that must never contain an endpoint key. */
async function quiet(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  token = jwt,
  payload?: unknown,
) {
  const res = await call(method, url, token, payload);
  bodies.push(res.body);
  return res;
}

async function registerWithEndpoint() {
  expect(
    (await quiet('POST', '/api/miner', jwt, { displayName: 'Ada GPUs', payoutAddress: PAYOUT }))
      .statusCode,
  ).toBe(201);
  const res = await call('POST', '/api/miner/endpoints', jwt, {
    url: vllm.url,
    modelSlug: 'test/echo',
  });
  expect(res.statusCode).toBe(201);
  const body = res.json<{ apiKey: string; command: string; endpoint: { id: string } }>();
  keysSeen.push(body.apiKey);
  return body;
}

async function reload(id: string) {
  const ep = await loadEndpoint(db, id);
  if (!ep) throw new Error('endpoint missing');
  return ep;
}

async function onboarded() {
  const { apiKey, endpoint } = await registerWithEndpoint();
  vllm.state.apiKey = apiKey;
  const res = await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`);
  expect(res.json<{ passed: boolean }>().passed).toBe(true);
  // Listed on the marketplace (M18) below test/echo's list price ($1 / $2 per 1M).
  const listed = await quiet('PUT', `/api/miner/endpoints/${endpoint.id}/listing`, jwt, {
    priceIn: '0.8',
    priceOut: '1.6',
  });
  expect(listed.statusCode).toBe(200);
  await redis.flushdb();
  const ep = await loadEndpoint(db, endpoint.id);
  if (!ep) throw new Error('endpoint missing');
  return ep;
}

describe('miner registration', () => {
  it('needs a 2FA session to register', async () => {
    expect((await quiet('GET', '/api/miner', jwtAal1)).json()).toEqual({
      miner: null,
      endpoints: [],
    });
    const res = await quiet('POST', '/api/miner', jwtAal1, { displayName: 'Ada' });
    expect(res.statusCode).toBe(403);
    expect(errorOf(res).code).toBe('miner_mfa_required');
  });

  it('validates the payout address for this network and audits changes', async () => {
    const bad = await quiet('POST', '/api/miner', jwt, {
      displayName: 'Ada',
      payoutAddress: '0x52908400098527886E0F7030069857D2E4169EE7',
    });
    expect(bad.statusCode).toBe(400);
    expect(errorOf(bad).message).toMatch(/Ethereum/);
    const mainnet = await quiet('POST', '/api/miner', jwt, {
      displayName: 'Ada',
      payoutAddress: 'prl1pr6yuq8u2r95wjzzgpdy8cpnncpl7l8zgy6x5q0367pnc53s2famqg7pt74',
    });
    expect(errorOf(mainnet).message).toMatch(/mainnet/);

    expect((await quiet('POST', '/api/miner', jwt, { displayName: 'Ada' })).statusCode).toBe(201);
    expect((await quiet('POST', '/api/miner', jwt, { displayName: 'Again' })).statusCode).toBe(409);
    const patched = await quiet('PATCH', '/api/miner', jwt, { payoutAddress: PAYOUT });
    expect(patched.json<{ miner: { payoutAddress: string } }>().miner.payoutAddress).toBe(PAYOUT);
    const audits = await db.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual([
      'miner.registered',
      'miner.payout_address_changed',
    ]);

    // The owner is emailed about the change, with when payouts to it resume.
    const sent = notifications.filter((n) => n.kind === 'payout_address_changed');
    expect(sent).toHaveLength(1);
    const n = sent[0];
    if (n?.kind !== 'payout_address_changed') throw new Error('no notification');
    expect(n).toMatchObject({ from: null, to: PAYOUT, displayName: 'Ada' });
    expect(n.email).toMatch(/@/);
    expect((n.holdUntil?.getTime() ?? 0) - n.changedAt.getTime()).toBe(48 * 3_600_000);

    // Setting the same address again is not a change: no audit row, no email.
    await quiet('PATCH', '/api/miner', jwt, { payoutAddress: PAYOUT });
    expect(notifications.filter((x) => x.kind === 'payout_address_changed')).toHaveLength(1);
  });
});

describe('endpoints', () => {
  it('only accepts models miners may serve, and shows the key once', async () => {
    await quiet('POST', '/api/miner', jwt, { displayName: 'Ada GPUs' });
    const notMinable = await quiet('POST', '/api/miner/endpoints', jwt, {
      url: vllm.url,
      modelSlug: 'test/byok-only',
    });
    expect(errorOf(notMinable).code).toBe('model_not_minable');
    const badUrl = await quiet('POST', '/api/miner/endpoints', jwt, {
      url: 'ftp://x',
      modelSlug: 'test/echo',
    });
    expect(errorOf(badUrl).code).toBe('invalid_url');

    const models = await quiet('GET', '/api/miner/models');
    expect(models.json<{ data: { slug: string; servedAs: string }[] }>().data).toEqual([
      expect.objectContaining({ slug: 'test/echo', servedAs: SERVED }),
    ]);

    const res = await call('POST', '/api/miner/endpoints', jwt, {
      url: `${vllm.url}/`,
      modelSlug: 'test/echo',
    });
    const body = res.json<{
      apiKey: string;
      command: string;
      endpoint: { status: string; url: string; keyLast4: string };
    }>();
    keysSeen.push(body.apiKey);
    expect(body.apiKey).toMatch(/^nmk_[\w-]{43}$/);
    expect(body.command).toContain(`vllm_miner:latest ${SERVED}`);
    expect(body.command).toContain(`--api-key ${body.apiKey}`);
    expect(body.endpoint).toMatchObject({
      status: 'paused',
      url: vllm.url,
      keyLast4: body.apiKey.slice(-4),
    });

    const row = await db.provider.findFirstOrThrow({ where: { kind: 'miner' } });
    expect(Buffer.from(row.platformKeyCiphertext ?? []).toString()).not.toContain(body.apiKey);
    expect(JSON.stringify((await quiet('GET', '/api/miner')).json())).not.toContain(body.apiKey);
  });

  it('routes only onboarded endpoints of active miners', async () => {
    const { endpoint } = await registerWithEndpoint();
    const ids = async () => {
      catalog.invalidate();
      return (await catalog.get()).router.providers.map((p) => p.id);
    };
    expect(await ids()).not.toContain(endpoint.id); // not onboarded yet
    vllm.state.apiKey = keysSeen.at(-1) ?? null;
    await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`);
    expect(await ids()).not.toContain(endpoint.id); // onboarded, but not listed (M18)
    await quiet('PUT', `/api/miner/endpoints/${endpoint.id}/listing`, jwt, {
      priceIn: '1',
      priceOut: '2',
    });
    expect(await ids()).toContain(endpoint.id);
    const info = (await catalog.get()).providers.get(endpoint.id);
    expect(info).toMatchObject({ kind: 'miner', minerId: expect.any(String) as string });
    await db.miner.updateMany({ data: { status: 'suspended' } });
    expect(await ids()).not.toContain(endpoint.id);
  });

  it('serves gateway traffic once it passes onboarding (register → onboard → /v1)', async () => {
    const ep = await onboarded();
    const dev = await createApiKey(db, randomUUID(), { creditMicros: 1_000_000_000n });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0); // the share draw picks the miner
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: bearer(dev.secret),
        payload: { model: 'test/echo', messages: [{ role: 'user', content: 'hello' }] },
      });
      expect(res.statusCode).toBe(200);
    } finally {
      random.mockRestore();
    }
    const event = await db.usageEvent.findFirstOrThrow();
    expect(event.providerId).toBe(ep.id);
    const earning = await db.ledgerEntry.findFirstOrThrow({ where: { type: 'miner_earning' } });
    expect(earning).toMatchObject({ refId: event.requestId, amountMicros: event.costMicros });
    expect(earning.amountMicros).toBeGreaterThan(0n);
  });

  it('hides other miners’ endpoints', async () => {
    const { endpoint } = await registerWithEndpoint();
    const other = await signToken({ sub: randomUUID(), aal: 'aal2' });
    await quiet('POST', '/api/miner', other, { displayName: 'Mallory' });
    expect(
      (await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`, other)).statusCode,
    ).toBe(404);
    expect(
      (await quiet('GET', `/api/miner/endpoints/${endpoint.id}/checks`, other)).statusCode,
    ).toBe(404);
    expect((await quiet('DELETE', `/api/miner/endpoints/${endpoint.id}`, other)).statusCode).toBe(
      404,
    );
  });

  it('can be removed before it serves traffic', async () => {
    const { endpoint } = await registerWithEndpoint();
    expect((await quiet('DELETE', `/api/miner/endpoints/${endpoint.id}`)).statusCode).toBe(200);
    expect(await db.provider.count({ where: { kind: 'miner' } })).toBe(0);
  });
});

describe('onboarding', () => {
  it('fails when vLLM runs without --api-key, then passes with it', async () => {
    const { apiKey, endpoint } = await registerWithEndpoint();
    const open = await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`);
    const r1 = open.json<{ passed: boolean; steps: { step: string; ok: boolean }[] }>();
    expect(r1.passed).toBe(false);
    expect(r1.steps.map((s) => [s.step, s.ok])).toEqual([
      ['health', true],
      ['auth_required', false],
    ]);

    // Checks are rate limited per endpoint.
    expect((await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`)).statusCode).toBe(
      429,
    );
    await redis.flushdb();

    vllm.state.apiKey = apiKey;
    const ok = await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`);
    const r2 = ok.json<{
      passed: boolean;
      steps: { step: string; ok: boolean }[];
      endpoint: { status: string; trustScore: number };
    }>();
    expect(r2.passed).toBe(true);
    expect(r2.steps.map((s) => s.step)).toEqual(['health', 'auth_required', 'models', 'suite']);
    expect(r2.endpoint).toMatchObject({ status: 'active', trustScore: 0.2 });
    // Nacre authenticated with the endpoint key on every call after the open check.
    const authed = vllm.state.requests.filter((r) => r.path.startsWith('/v1/') && r.auth);
    expect(authed.every((r) => r.auth === `Bearer ${apiKey}`)).toBe(true);
    const checks = await quiet('GET', `/api/miner/endpoints/${endpoint.id}/checks`);
    expect(
      checks.json<{ data: { kind: string; passed: boolean }[] }>().data.map((c) => c.passed),
    ).toEqual([true, false]);
  });

  it('rejects a server that lists the wrong model, answers as another model, or answers wrongly', async () => {
    const { apiKey, endpoint } = await registerWithEndpoint();
    vllm.state.apiKey = apiKey;
    const run = async () => {
      await redis.flushdb();
      return (await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`)).json<{
        passed: boolean;
        steps: { step: string; ok: boolean; message: string }[];
      }>();
    };

    vllm.state.models = ['meta-llama/Llama-3.1-8B-Instruct'];
    let r = await run();
    expect(r.passed).toBe(false);
    expect(r.steps.at(-1)).toMatchObject({ step: 'models', ok: false });
    expect(r.steps.at(-1)?.message).toMatch(/Expected exactly/);

    vllm.state.models = [SERVED];
    vllm.state.answersAs = 'some/cheaper-model';
    r = await run();
    expect(r.steps.at(-1)).toMatchObject({ step: 'suite', ok: false });
    expect(r.steps.at(-1)?.message).toMatch(/Answered as some\/cheaper-model/);

    vllm.state.answersAs = null;
    vllm.state.mode = 'wrong';
    r = await run();
    expect(r.steps.at(-1)?.message).toMatch(/0 of 5 correct/);
    expect((await db.provider.findUniqueOrThrow({ where: { id: endpoint.id } })).status).toBe(
      'paused',
    );
  });

  it('treats an unreachable or redirecting server as down', async () => {
    const { endpoint } = await registerWithEndpoint();
    vllm.state.mode = 'down';
    const r = (await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`)).json<{
      steps: { message: string }[];
    }>();
    expect(r.steps[0]?.message).toMatch(/connect/i);
    await redis.flushdb();
    vllm.state.mode = 'redirect';
    const r2 = (await quiet('POST', `/api/miner/endpoints/${endpoint.id}/onboard`)).json<{
      steps: { message: string }[];
    }>();
    expect(r2.steps[0]?.message).toMatch(/redirect/);
  });

  it('requires onboarding again after rotating the key', async () => {
    const ep = await onboarded();
    const res = await call('POST', `/api/miner/endpoints/${ep.id}/rotate-key`);
    const { apiKey } = res.json<{ apiKey: string }>();
    keysSeen.push(apiKey);
    const after = await db.provider.findUniqueOrThrow({ where: { id: ep.id } });
    expect(after).toMatchObject({
      status: 'paused',
      onboardedAt: null,
      platformKeyLast4: apiKey.slice(-4),
    });
  });
});

describe('health and spot checks', () => {
  it('pauses after 3 failed health checks and recovers on its own', async () => {
    let ep = await onboarded();
    vllm.state.mode = 'down';
    for (let i = 0; i < 3; i++) {
      await healthCheckEndpoint(service, ep);
      ep = await reload(ep.id);
    }
    expect(ep).toMatchObject({ status: 'paused', healthFailures: 3 });
    vllm.state.mode = 'correct';
    expect(await healthCheckEndpoint(service, ep)).toBe('active');
    expect(await db.provider.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({
      status: 'active',
      healthFailures: 0,
    });
  });

  it('suspends at once when the endpoint swaps its model', async () => {
    const ep = await onboarded();
    vllm.state.models = ['some/other-model'];
    expect(await healthCheckEndpoint(service, ep)).toBe('suspended');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'miner.endpoint.suspended' },
    });
    expect(audit.meta).toMatchObject({ reason: 'model_mismatch' });
  });

  it('moves trust with spot checks and suspends after repeated failures', async () => {
    let ep = await onboarded();
    const prompt = SPOT_CHECK_SUITE[0] as (typeof SPOT_CHECK_SUITE)[number];
    expect(await spotCheckEndpoint(service, ep, prompt)).toBe(true);
    ep = await reload(ep.id);
    expect(ep.trustScore).toBe(0.22);
    vllm.state.mode = 'wrong';
    for (let i = 0; i < 3; i++) {
      await spotCheckEndpoint(service, ep, prompt);
      ep = await reload(ep.id);
    }
    expect(ep).toMatchObject({ status: 'suspended', trustScore: 0 });
  });

  it('runs one round across instances thanks to the lock', async () => {
    const ep = await onboarded();
    await db.provider.update({ where: { id: ep.id }, data: { lastSpotCheckAt: null } });
    vllm.state.requests.length = 0;
    const mk = () =>
      createMinerScheduler({
        ...service,
        redis,
        healthIntervalMs: 30_000,
        spotIntervalMs: 600_000,
      });
    await Promise.all([mk().round(), mk().round()]);
    const models = vllm.state.requests.filter((r) => r.path === '/v1/models');
    const completions = vllm.state.requests.filter((r) => r.path === '/v1/chat/completions');
    expect(models).toHaveLength(1);
    expect(completions).toHaveLength(1);
    expect(
      (await db.provider.findUniqueOrThrow({ where: { id: ep.id } })).lastSpotCheckAt,
    ).not.toBeNull();
  });
});

describe('admin', () => {
  it('lists miners and suspends or reinstates them with their endpoints', async () => {
    const ep = await onboarded();
    const adminId = randomUUID();
    await db.user.create({ data: { id: adminId, email: 'admin@nacre.test', role: 'admin' } });
    const admin = await signToken({ sub: adminId, email: 'admin@nacre.test', aal: 'aal2' });

    expect((await quiet('GET', '/api/admin/miners', jwt)).statusCode).toBe(403);
    const list = (await quiet('GET', '/api/admin/miners', admin)).json<{
      data: { id: string; endpoints: { status: string }[] }[];
    }>();
    expect(list.data[0]?.endpoints[0]?.status).toBe('active');
    const minerId = list.data[0]?.id ?? '';

    await quiet('POST', `/api/admin/miners/${minerId}/status`, admin, {
      status: 'suspended',
      reason: 'test',
    });
    expect((await db.provider.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe(
      'suspended',
    );
    const blocked = await quiet('POST', `/api/miner/endpoints/${ep.id}/onboard`);
    expect(errorOf(blocked).code).toBe('miner_suspended');

    await quiet('POST', `/api/admin/miners/${minerId}/status`, admin, {
      status: 'active',
      reason: 'appeal ok',
    });
    expect(await db.provider.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({
      status: 'paused',
      onboardedAt: null,
    });
  });

  it('sets which models miners may serve', async () => {
    const adminId = randomUUID();
    await db.user.create({ data: { id: adminId, email: 'admin@nacre.test', role: 'admin' } });
    const admin = await signToken({ sub: adminId, email: 'admin@nacre.test', aal: 'aal2' });
    const m = await db.model.findUniqueOrThrow({ where: { slug: 'test/echo' } });
    const res = await quiet('PATCH', `/api/admin/models/${m.id}`, admin, { minerModelName: null });
    expect(res.statusCode).toBe(200);
    expect((await quiet('GET', '/api/miner/models')).json<{ data: unknown[] }>().data).toEqual([]);
    const bad = await quiet('PATCH', `/api/admin/models/${m.id}`, admin, {
      minerModelName: 'has spaces',
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('marketplace listings (M18)', () => {
  it('validates prices, caps them at the list price, and shows earnings after fees', async () => {
    const { endpoint } = await registerWithEndpoint();
    const put = (body: object, token = jwt) =>
      quiet('PUT', `/api/miner/endpoints/${endpoint.id}/listing`, token, body);
    const bad = await put({ priceIn: 'cheap', priceOut: '1' });
    expect(bad.statusCode).toBe(400);
    expect(errorOf(bad)).toMatchObject({ code: 'invalid_price', param: 'priceIn' });
    const high = await put({ priceIn: '1', priceOut: '2.000001' });
    expect(high.statusCode).toBe(400);
    expect(errorOf(high)).toMatchObject({ code: 'price_above_list', param: 'priceOut' });

    const ok = await put({ priceIn: '0.5', priceOut: '1' });
    expect(ok.statusCode).toBe(200);
    // 15 % network fee + 5 % commission: the owner keeps 80 %.
    expect(ok.json<{ listing: unknown }>().listing).toMatchObject({
      status: 'listed',
      priceIn: '0.5',
      priceOut: '1',
      earnIn: '0.4',
      earnOut: '0.8',
    });
    const repriced = await put({ priceIn: '0.6', priceOut: '1.2' });
    expect(repriced.json<{ listing: { priceIn: string } }>().listing.priceIn).toBe('0.6');
    expect(await db.listing.count()).toBe(1);

    // Someone else can't list or delist it.
    const other = await signToken({ sub: randomUUID(), aal: 'aal2' });
    await quiet('POST', '/api/miner', other, { displayName: 'Mallory' });
    expect((await put({ priceIn: '0.1', priceOut: '0.1' }, other)).statusCode).toBe(404);

    const off = await quiet('DELETE', `/api/miner/endpoints/${endpoint.id}/listing`);
    expect(off.statusCode).toBe(200);
    expect((await db.listing.findFirstOrThrow()).status).toBe('delisted');
    expect((await quiet('DELETE', `/api/miner/endpoints/${endpoint.id}/listing`)).statusCode).toBe(
      404,
    );
    const audits = await db.auditLog.findMany({
      where: { action: { startsWith: 'listing.' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'listing.created',
      'listing.updated',
      'listing.delisted',
    ]);
  });

  it('shows live listings publicly without URLs, keys or owner details', async () => {
    const ep = await onboarded();
    const res = await app.inject({ method: 'GET', url: '/api/marketplace' });
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: Array<Record<string, unknown>> }>().data;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      model: { slug: 'test/echo' },
      priceIn: '0.8',
      priceOut: '1.6',
      listPriceIn: '1',
      listPriceOut: '2',
      gpus: null,
      requests30d: 0,
    });
    for (const secret of [vllm.url, ep.id, ep.minerId ?? 'none', 'Ada GPUs', ...keysSeen]) {
      expect(res.body).not.toContain(secret);
    }
  });
});
