import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { holds as makeHolds } from '../src/billing/holds.js';
import { ledgerBalance } from '../src/billing/ledger.js';
import { recordUsage } from '../src/billing/metering.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { bearer, buildTestApp, errorOf, resetDb, signToken } from './helpers.js';
import { createApiKey, seedTestCatalog, TEST_CREDIT_MICROS } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let upstream: MockUpstream;
let accountId: string;

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog } = await buildTestApp({
    envOverrides: { BYOK_FEE_BPS_FREE: '1000', BYOK_MONTHLY_REQUESTS_FREE: '2' },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  await seedTestCatalog(db, upstream.url);
});
afterAll(async () => {
  await app.close();
  await upstream.close();
});

async function account(creditMicros: bigint = TEST_CREDIT_MICROS) {
  accountId = randomUUID();
  return (await createApiKey(db, accountId, { creditMicros })).secret;
}
const chat = (key: string, extra: Record<string, unknown> = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/chat/completions',
    headers: bearer(key),
    payload: { model: 'test/echo', messages: [{ role: 'user', content: 'hello' }], ...extra },
  });
const heldMicros = () => makeHolds(redis, db).heldMicros(accountId);

describe('metering', () => {
  it('records a usage event and an idempotent ledger debit, then frees the hold', async () => {
    const key = await account();
    const res = await chat(key);
    expect(res.statusCode).toBe(200);
    const event = await db.usageEvent.findFirstOrThrow();
    expect(event).toMatchObject({
      requestId: res.headers['x-request-id'],
      modelSlug: 'test/echo',
      credentialSource: 'platform',
      inputTokens: 11,
      outputTokens: 5,
      cachedTokens: 2,
      priceMicros: 21n, // 11 × $1/1M + 5 × $2/1M, rounded up per side
      costMicros: 9n, // 11 × $0.50/1M → 6 µ$, 5 × $0.50/1M → 3 µ$ (rounded up per side)
      status: 'success',
      usageEstimated: false,
    });
    const debit = await db.ledgerEntry.findFirstOrThrow({ where: { type: 'usage' } });
    expect(debit).toMatchObject({ amountMicros: -21n, idempotencyKey: `usage:${event.requestId}` });
    expect(await ledgerBalance(db, accountId)).toBe(TEST_CREDIT_MICROS - 21n);
    expect(await heldMicros()).toBe(0n);
  });

  it('returns 402 before calling any provider when credits are short', async () => {
    const key = await account(0n);
    const res = await chat(key, { max_tokens: 100 });
    expect(res.statusCode).toBe(402);
    expect(errorOf(res)).toMatchObject({ type: 'insufficient_quota', code: 'insufficient_quota' });
    expect(errorOf(res).message).toMatch(/may cost up to \$0\.0002\d* and \$0 is available/);
    expect(upstream.calls).toHaveLength(0);
    expect(await db.usageEvent.count()).toBe(0);
  });

  it('suggests max_tokens when the reservation assumed the model maximum', async () => {
    const key = await account(5_000n);
    const res = await chat(key);
    expect(res.statusCode).toBe(402);
    expect(errorOf(res).message).toContain('set max_tokens');
  });

  it('never lets concurrent requests spend more than the balance', async () => {
    // Each request reserves ~2,000 µ$ (1,000 output tokens × $2/1M + a few prompt tokens).
    const key = await account(9_000n);
    upstream.mode.set('a', 'slow');
    const results = await Promise.all(
      Array.from({ length: 12 }, () => chat(key, { max_tokens: 1_000 })),
    );
    const ok = results.filter((r) => r.statusCode === 200).length;
    const refused = results.filter((r) => r.statusCode === 402).length;
    expect(ok).toBe(4); // floor(9,000 / ~2,005)
    expect(refused).toBe(8);
    expect(await ledgerBalance(db, accountId)).toBe(9_000n - 4n * 21n);
    expect(await heldMicros()).toBe(0n);
  });

  it('charges nothing when every provider fails, and frees the hold', async () => {
    const key = await account();
    upstream.mode.set('a', 'fail-500');
    upstream.mode.set('b', 'fail-500');
    expect((await chat(key)).statusCode).toBe(502);
    expect(await db.usageEvent.findFirstOrThrow()).toMatchObject({
      status: 'error',
      priceMicros: 0n,
      errorCode: 'upstream_error',
    });
    expect(await db.ledgerEntry.count({ where: { type: 'usage' } })).toBe(0);
    expect(await heldMicros()).toBe(0n);
  });

  it('meters streams, and estimates usage when the upstream reports none', async () => {
    const key = await account();
    expect((await chat(key, { stream: true })).statusCode).toBe(200);
    expect(await db.usageEvent.findFirstOrThrow()).toMatchObject({
      stream: true,
      inputTokens: 11,
      priceMicros: 21n,
    });

    upstream.mode.set('a', 'no-usage');
    await chat(key, { messages: [{ role: 'user', content: 'x'.repeat(400) }] });
    const estimated = await db.usageEvent.findFirstOrThrow({ where: { usageEstimated: true } });
    expect(estimated.inputTokens).toBeGreaterThanOrEqual(100);
    expect(estimated.priceMicros).toBeGreaterThan(0n);
  });

  it('records usage idempotently per request id', async () => {
    await account();
    const h = makeHolds(redis, db);
    const r = {
      requestId: 'req_dup',
      accountId,
      apiKeyId: randomUUID(),
      candidate: null,
      modelSlug: 'test/echo',
      charges: null,
      status: 'error' as const,
      stream: false,
    };
    await recordUsage({ db, holds: h }, r, false);
    await recordUsage({ db, holds: h }, r, false);
    expect(await db.usageEvent.count()).toBe(1);
  });

  it('enforces the monthly BYOK request quota and returns slots for failed requests', async () => {
    const key = await account();
    const jwt = await signToken({ sub: accountId });
    await app.inject({
      method: 'PUT',
      url: '/api/provider-keys/c',
      headers: bearer(jwt),
      payload: { apiKey: 'sk-user-C-quota-123456' },
    });
    const byok = () => chat(key, { model: 'test/byok-only' });

    upstream.mode.set('c', 'fail-500');
    expect((await byok()).statusCode).toBe(502); // failed: slot returned
    upstream.mode.delete('c');
    expect((await byok()).statusCode).toBe(200);
    expect((await byok()).statusCode).toBe(200);
    const third = await byok();
    expect(third.statusCode).toBe(429);
    expect(errorOf(third).code).toBe('byok_quota_exceeded');

    // BYOK requests are charged the platform fee (10 % of 21 µ$ → 3 µ$), not tokens.
    const fees = await db.ledgerEntry.findMany({ where: { type: 'platform_fee' } });
    expect(fees.map((f) => f.amountMicros)).toEqual([-3n, -3n]);
  });
});
