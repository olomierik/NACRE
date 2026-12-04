import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordUsage } from '../src/billing/metering.js';
import { holds as makeHolds } from '../src/billing/holds.js';
import { encryptSecret, platformKeyContext } from '../src/lib/crypto/envelope.js';
import type { Db } from '../src/lib/db.js';
import { tokenCostMicros } from '../src/lib/money.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { createMinerFetch } from '../src/modules/miners/fetch.js';
import {
  bearer,
  buildTestApp,
  errorOf,
  resetDb,
  signToken,
  TEST_MASTER_KEY_B64,
} from './helpers.js';
import { startFakeVllm } from './fake-vllm.js';
import { createApiKey, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

const SERVED = 'pearl-ai/Test-8B-Instruct-pearl';
const FEE_BPS = 1500n;
const COMMISSION_BPS = 500n;

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let upstream: MockUpstream;
let gpuLow: Awaited<ReturnType<typeof startFakeVllm>>;
let gpuHigh: Awaited<ReturnType<typeof startFakeVllm>>;
let seeded: Awaited<ReturnType<typeof seedTestCatalog>>;

beforeAll(async () => {
  upstream = await startMockUpstream();
  gpuLow = await startFakeVllm(SERVED);
  gpuHigh = await startFakeVllm(SERVED);
  ({ app, db, redis, catalog } = await buildTestApp({
    envOverrides: {
      MINER_ALLOW_PRIVATE_URLS: 'true',
      MINER_SHARE_BPS: '1000',
      MINER_NETWORK_FEE_BPS: FEE_BPS.toString(),
      MARKETPLACE_COMMISSION_BPS: COMMISSION_BPS.toString(),
      MINER_PREMIUM_MIN_TRUST: '0.5',
      RATE_LIMIT_RPM_PER_KEY: '100000',
      RATE_LIMIT_RPM_PER_ACCOUNT: '100000',
    },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  gpuLow.reset();
  gpuHigh.reset();
  seeded = await seedTestCatalog(db, upstream.url);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await app.close();
  await upstream.close();
  await gpuLow.close();
  await gpuHigh.close();
});

/**
 * An onboarded miner endpoint serving `modelIds`, as M10 leaves it after passing checks,
 * listed on the marketplace (M18) at the model's list price unless `price` is given.
 */
async function addMiner(
  gpu: Awaited<ReturnType<typeof startFakeVllm>>,
  trustScore: number,
  modelIds: string[],
  price?: { in: bigint; out: bigint },
) {
  const userId = randomUUID();
  await db.user.create({ data: { id: userId, email: `${userId.slice(0, 8)}@miner.test` } });
  const miner = await db.miner.create({ data: { userId, displayName: `GPU ${trustScore}` } });
  const provider = await db.provider.create({
    data: {
      slug: `miner-${randomUUID().slice(0, 8)}`,
      name: 'miner endpoint',
      adapter: 'openai_compat',
      kind: 'miner',
      minerId: miner.id,
      baseUrl: `${gpu.url}/v1`,
      status: 'active',
      resaleAllowed: false,
      trustScore,
      onboardedAt: new Date(),
      firstTokenTimeoutMs: 2_000,
    },
  });
  const key = `nmk_${randomUUID()}`;
  const enc = encryptSecret(
    key,
    Buffer.from(TEST_MASTER_KEY_B64, 'base64'),
    platformKeyContext(provider.id),
  );
  await db.provider.update({
    where: { id: provider.id },
    data: {
      platformKeyCiphertext: new Uint8Array(enc.ciphertext),
      platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
      platformKeyLast4: key.slice(-4),
    },
  });
  for (const modelId of modelIds) {
    await db.providerModel.create({
      data: {
        providerId: provider.id,
        modelId,
        upstreamModelName: SERVED,
        costInMicrosPer1M: 0n,
        costOutMicrosPer1M: 0n,
      },
    });
  }
  const model = await db.model.findUniqueOrThrow({ where: { id: modelIds[0] ?? '' } });
  await db.listing.create({
    data: {
      providerId: provider.id,
      minerId: miner.id,
      priceInMicrosPer1M: price?.in ?? model.inputPriceMicrosPer1M,
      priceOutMicrosPer1M: price?.out ?? model.outputPriceMicrosPer1M,
    },
  });
  gpu.state.apiKey = key;
  return { userId, minerId: miner.id, providerId: provider.id };
}

async function pearlOnlyModel() {
  return db.model.create({
    data: {
      slug: 'test/pearl',
      displayName: 'Pearl test model',
      vendor: 'test',
      contextLength: 32_000,
      maxOutputTokens: 4_096,
      inputPriceMicrosPer1M: 3_000_000n,
      outputPriceMicrosPer1M: 7_000_000n,
      supportsTools: false,
      supportsVision: false,
      supportsJsonMode: false,
      minerModelName: SERVED,
    },
  });
}

async function developer(plan: 'free' | 'pro' = 'free', policy?: 'byok_only') {
  const id = randomUUID();
  const { secret } = await createApiKey(db, id, { creditMicros: 1_000_000_000n });
  if (plan !== 'free' || policy) {
    await db.accountSettings.create({
      data: { accountId: id, plan, ...(policy ? { byokPolicy: policy } : {}) },
    });
  }
  return { id, key: secret };
}

const chat = (key: string, model: string, content: string, extra: object = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/chat/completions',
    headers: bearer(key),
    payload: { model, messages: [{ role: 'user', content }], ...extra },
  });

/** Prompts of varied length so token counts (and rounding) differ per request. */
const prompt = (i: number) => `request ${String(i)} ${'x'.repeat(i % 37)}`;

/** Earnings must equal usage-event cost, row for row and in total, at the fee split. */
async function expectReconciled(minerEndpointIds: string[]) {
  const events = await db.usageEvent.findMany();
  const earnings = await db.ledgerEntry.findMany({ where: { type: 'miner_earning' } });
  const earningByRef = new Map(earnings.map((e) => [e.refId, e]));
  let minerEvents = 0;
  for (const ev of events) {
    const earning = earningByRef.get(ev.requestId);
    if (ev.providerId && minerEndpointIds.includes(ev.providerId)) {
      minerEvents++;
      // earning = price − floor(price × (network fee + commission)); together exactly the price.
      const fee = (ev.priceMicros * (FEE_BPS + COMMISSION_BPS)) / 10_000n;
      expect(ev.costMicros).toBe(ev.priceMicros - fee);
      expect(earning?.amountMicros).toBe(ev.costMicros);
      expect(earning?.accountId).toBeNull();
      expect(earning?.minerId).not.toBeNull();
    } else {
      expect(earning).toBeUndefined();
    }
  }
  expect(earnings).toHaveLength(minerEvents);
  // Per miner: ledger total = sum of the costs of the events its endpoints served.
  const providers = await db.provider.findMany({ where: { id: { in: minerEndpointIds } } });
  for (const p of providers) {
    const fromLedger = earnings
      .filter((e) => e.minerId === p.minerId)
      .reduce((n, e) => n + e.amountMicros, 0n);
    const fromUsage = events
      .filter((e) => e.providerId === p.id)
      .reduce((n, e) => n + e.costMicros, 0n);
    expect(fromLedger).toBe(fromUsage);
  }
  // Developers were debited exactly what they were charged.
  const debits = await db.ledgerEntry.aggregate({
    where: { type: 'usage' },
    _sum: { amountMicros: true },
  });
  const charged = events.reduce((n, e) => n + e.priceMicros, 0n);
  expect(-(debits._sum.amountMicros ?? 0n)).toBe(charged);
  return { events, earnings };
}

describe('miner traffic', () => {
  it('splits simulated load per policy and reconciles earnings exactly', async () => {
    const low = await addMiner(gpuLow, 0.2, [seeded.models.echo.id]);
    const high = await addMiner(gpuHigh, 0.6, [seeded.models.echo.id]);
    const dev = await developer();
    const N = 600;
    for (let i = 0; i < N; i += 30) {
      const batch = await Promise.all(
        Array.from({ length: 30 }, (_, j) => chat(dev.key, 'test/echo', prompt(i + j))),
      );
      for (const r of batch) expect(r.statusCode, r.body).toBe(200);
    }
    const events = await db.usageEvent.findMany();
    expect(events).toHaveLength(N);
    const toLow = events.filter((e) => e.providerId === low.providerId).length;
    const toHigh = events.filter((e) => e.providerId === high.providerId).length;
    const toMiners = toLow + toHigh;
    // 10 % share: expected 60, σ ≈ 7.3; ±4σ bounds make a false failure ~1 in 15,000.
    expect(toMiners).toBeGreaterThanOrEqual(31);
    expect(toMiners).toBeLessThanOrEqual(89);
    // Within the miner share, picks follow trust (0.2 : 0.6 → 25 % : 75 %).
    expect(toHigh).toBeGreaterThan(toLow);
    expect(toLow).toBeGreaterThan(0);
    expect(gpuLow.state.requests.filter((r) => r.path.endsWith('/completions'))).toHaveLength(
      toLow,
    );
    await expectReconciled([low.providerId, high.providerId]);

    // The miner's dashboard shows the same numbers.
    const jwt = await signToken({ sub: high.userId, aal: 'aal2' });
    const res = await app.inject({
      method: 'GET',
      url: '/api/miner/earnings',
      headers: bearer(jwt),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      data: {
        allTimeMicros: string;
        last30d: { requests: number; earnedMicros: string };
        daily: { date: string; earnedMicros: string }[];
        endpoints: { id: string; requests: number; earnedMicros: string }[];
      };
    }>().data;
    const highEarned = (
      await db.ledgerEntry.aggregate({
        where: { minerId: high.minerId },
        _sum: { amountMicros: true },
      })
    )._sum.amountMicros;
    expect(BigInt(body.allTimeMicros)).toBe(highEarned);
    expect(body.last30d).toMatchObject({ requests: toHigh, earnedMicros: String(highEarned) });
    expect(body.daily).toHaveLength(30);
    expect(body.daily.at(-1)?.earnedMicros).toBe(String(highEarned));
    expect(body.endpoints).toEqual([
      expect.objectContaining({
        id: high.providerId,
        requests: toHigh,
        earnedMicros: String(highEarned),
      }),
    ]);
  });

  it('sends miner-only models to miners every time, streaming included', async () => {
    const pearl = await pearlOnlyModel();
    const m = await addMiner(gpuHigh, 0.2, [pearl.id]);
    const dev = await developer();
    for (let i = 0; i < 10; i++) {
      expect((await chat(dev.key, 'test/pearl', prompt(i))).statusCode).toBe(200);
    }
    const stream = await chat(dev.key, 'test/pearl', 'stream please', { stream: true });
    expect(stream.statusCode).toBe(200);
    expect(stream.body).toContain('I do not know');
    expect(stream.body).toContain('[DONE]');
    // The miner sees our endpoint key and its own model name, nothing of the developer's key.
    expect(gpuHigh.state.requests.every((r) => r.auth === `Bearer ${gpuHigh.state.apiKey}`)).toBe(
      true,
    );
    const { events } = await expectReconciled([m.providerId]);
    expect(events).toHaveLength(11);
    expect(events.every((e) => e.providerId === m.providerId)).toBe(true);
    // The provider header stays anonymous.
    expect(stream.headers['x-nacre-provider']).toMatch(/^p_[0-9a-f]{12}$/);
  });

  it('keeps paid-plan traffic on trusted miners only', async () => {
    const pearl = await pearlOnlyModel();
    const low = await addMiner(gpuLow, 0.2, [pearl.id]);
    const high = await addMiner(gpuHigh, 0.6, [pearl.id]);
    const pro = await developer('pro');
    for (let i = 0; i < 15; i++) {
      expect((await chat(pro.key, 'test/pearl', prompt(i))).statusCode).toBe(200);
    }
    const events = await db.usageEvent.findMany();
    expect(events.every((e) => e.providerId === high.providerId)).toBe(true);
    // With no trusted miner left, paid traffic gets a clear error instead of a low-trust GPU.
    await db.provider.update({ where: { id: high.providerId }, data: { trustScore: 0.4 } });
    catalog.invalidate();
    const res = await chat(pro.key, 'test/pearl', 'hello');
    expect(res.statusCode).toBe(503);
    expect(errorOf(res).code).toBe('no_provider_available');
    // Free-plan traffic may still use them.
    const free = await developer();
    expect((await chat(free.key, 'test/pearl', 'hello')).statusCode).toBe(200);
    const last = await db.usageEvent.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    expect([low.providerId, high.providerId]).toContain(last.providerId);
  });

  it('falls back to platform providers when the chosen miner fails, without paying it', async () => {
    const m = await addMiner(gpuLow, 0.6, [seeded.models.echo.id]);
    gpuLow.state.mode = 'down';
    vi.spyOn(Math, 'random').mockReturnValue(0); // force the miner draw
    const dev = await developer();
    const res = await chat(dev.key, 'test/echo', 'hello');
    expect(res.statusCode).toBe(200);
    expect(gpuLow.state.requests.length).toBeGreaterThan(0);
    const ev = await db.usageEvent.findFirstOrThrow();
    expect(ev.providerId).toBe(seeded.providers.a.id);
    expect(await db.ledgerEntry.count({ where: { type: 'miner_earning' } })).toBe(0);
    await expectReconciled([m.providerId]);
  });

  it('charges the listing price, prefers cheaper listings, and stops at delisting (M18)', async () => {
    const pearl = await pearlOnlyModel();
    // Half the list price on the cheap GPU; list price on the other, equal trust.
    const cheap = await addMiner(gpuLow, 0.9, [pearl.id], { in: 1_500_000n, out: 3_500_000n });
    const dear = await addMiner(gpuHigh, 0.9, [pearl.id]);
    const dev = await developer();
    for (let i = 0; i < 90; i++) {
      expect((await chat(dev.key, 'test/pearl', prompt(i))).statusCode).toBe(200);
    }
    const events = await db.usageEvent.findMany();
    const byProvider = (id: string) => events.filter((e) => e.providerId === id);
    // Weights 2:1, so about 60 of 90; ±4σ (σ ≈ 4.5) keeps the test stable.
    expect(byProvider(cheap.providerId).length).toBeGreaterThan(42);
    expect(byProvider(dear.providerId).length).toBeLessThan(48);
    // Each request is charged at its listing's price: the cheap one exactly half.
    for (const ev of byProvider(cheap.providerId)) {
      const list =
        tokenCostMicros(ev.inputTokens, pearl.inputPriceMicrosPer1M) +
        tokenCostMicros(ev.outputTokens, pearl.outputPriceMicrosPer1M);
      const half =
        tokenCostMicros(ev.inputTokens, 1_500_000n) + tokenCostMicros(ev.outputTokens, 3_500_000n);
      expect(ev.priceMicros).toBe(half);
      expect(ev.priceMicros).toBeLessThanOrEqual(list);
    }
    await expectReconciled([cheap.providerId, dear.providerId]);

    // Delisted endpoints get no more traffic.
    await db.listing.updateMany({
      where: { providerId: cheap.providerId },
      data: { status: 'delisted', delistedAt: new Date() },
    });
    catalog.invalidate();
    gpuLow.reset();
    for (let i = 0; i < 10; i++) await chat(dev.key, 'test/pearl', prompt(i));
    expect(gpuLow.state.requests).toHaveLength(0);
  });

  it('never routes byok_only accounts or unonboarded endpoints to miners', async () => {
    const pearl = await pearlOnlyModel();
    const m = await addMiner(gpuHigh, 0.9, [pearl.id]);
    const own = await developer('free', 'byok_only');
    const res = await chat(own.key, 'test/pearl', 'hello');
    expect(res.statusCode).toBe(403);
    expect(errorOf(res).code).toBe('byok_required');
    await db.provider.update({ where: { id: m.providerId }, data: { onboardedAt: null } });
    catalog.invalidate();
    const dev = await developer();
    expect((await chat(dev.key, 'test/pearl', 'hello')).statusCode).toBe(503);
    expect(gpuHigh.state.requests).toHaveLength(0);
  });

  it('credits each request once even if metering runs twice', async () => {
    const pearl = await pearlOnlyModel();
    const m = await addMiner(gpuHigh, 0.5, [pearl.id]);
    const dev = await developer();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect((await chat(dev.key, 'test/pearl', 'hello')).statusCode).toBe(200);
    const ev = await db.usageEvent.findFirstOrThrow();
    const loaded = await catalog.get();
    const provider = loaded.router.providers.find((p) => p.id === m.providerId);
    const model = loaded.router.models.find((x) => x.id === pearl.id);
    const route = loaded.router.routes.find((r) => r.providerId === m.providerId);
    if (!provider || !model || !route) throw new Error('catalog missing miner');
    const charges = {
      inputTokens: ev.inputTokens,
      outputTokens: ev.outputTokens,
      cachedTokens: 0,
      usageEstimated: false,
      equivalentValueMicros: ev.priceMicros,
      priceMicros: ev.priceMicros,
      costMicros: ev.costMicros,
      platformFeeMicros: 0n,
    };
    await recordUsage(
      { db, holds: makeHolds(redis, db) },
      {
        requestId: ev.requestId,
        accountId: dev.id,
        apiKeyId: null,
        candidate: { model, provider, route, credential: 'platform', score: 0 },
        minerId: m.minerId,
        modelSlug: 'test/pearl',
        charges,
        status: 'success',
        stream: false,
      },
      false,
    );
    expect(await db.ledgerEntry.count({ where: { type: 'miner_earning' } })).toBe(1);
    await expectReconciled([m.providerId]);
  });

  it('refuses ledger rows without exactly one owner (database check)', async () => {
    await expect(
      db.ledgerEntry.create({
        data: { idempotencyKey: 'orphan', type: 'adjustment', amountMicros: 1n },
      }),
    ).rejects.toThrow();
  });
});

describe('guarded miner fetch', () => {
  it('refuses private addresses and redirects', async () => {
    const strict = createMinerFetch({ allowPrivate: false });
    // An IP literal skips DNS, so it is checked directly.
    await expect(strict(`${gpuLow.url}/health`)).rejects.toMatchObject({ code: 'blocked_address' });
    await expect(strict('http://[::ffff:10.0.0.1]/v1/models')).rejects.toMatchObject({
      code: 'blocked_address',
    });
    const local = createMinerFetch({ allowPrivate: true });
    expect((await local(`${gpuLow.url}/health`)).status).toBe(200);
    // A hostname goes through the guarded lookup, which refuses loopback answers.
    const port = new URL(gpuLow.url).port;
    await expect(strict(`http://localhost:${port}/health`)).rejects.toMatchObject({
      cause: expect.objectContaining({ code: 'blocked_address' }) as unknown,
    });
    gpuLow.state.mode = 'redirect';
    await expect(local(`${gpuLow.url}/v1/models`)).rejects.toMatchObject({ code: 'redirect' });
  });
});
