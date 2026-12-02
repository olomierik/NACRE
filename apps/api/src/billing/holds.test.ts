import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../lib/db.js';
import { createRedis, type RedisClient } from '../lib/redis.js';
import { TEST_DATABASE_URL } from '../../test/global-setup.js';
import { resetDb } from '../../test/helpers.js';
import { holds as makeHolds, type Holds } from './holds.js';
import { appendLedger, ledgerBalance } from './ledger.js';

let db: Db;
let redis: RedisClient;
let h: Holds;
let accountId: string;

beforeAll(() => {
  db = createDb(TEST_DATABASE_URL);
  redis = createRedis('redis://localhost:6379/1', `test:${randomUUID()}:`);
  h = makeHolds(redis, db);
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  accountId = randomUUID();
  await db.user.create({ data: { id: accountId, email: 'h@example.com' } });
  await db.account.create({ data: { id: accountId, ownerUserId: accountId, name: 'P' } });
});
afterAll(async () => {
  await redis.quit();
  await db.$disconnect();
});

const credit = (micros: bigint, key: string = randomUUID()) =>
  appendLedger(db, { idempotencyKey: key, accountId, type: 'adjustment', amountMicros: micros });

describe('ledger', () => {
  it('is idempotent per key and sums to the balance', async () => {
    expect((await credit(5_000_000n, 'k1')).created).toBe(true);
    expect((await credit(5_000_000n, 'k1')).created).toBe(false);
    await appendLedger(db, {
      idempotencyKey: 'd1',
      accountId,
      type: 'usage',
      amountMicros: -1_250_000n,
    });
    expect(await ledgerBalance(db, accountId)).toBe(3_750_000n);
  });

  it('rejects updates and deletes at the database level', async () => {
    const { entry } = await credit(1n);
    await expect(
      db.ledgerEntry.update({ where: { id: entry.id }, data: { amountMicros: 2n } }),
    ).rejects.toThrow(/append-only/);
    await expect(db.ledgerEntry.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
  });
});

describe('holds', () => {
  it('admits holds up to balance + credit limit, then refuses', async () => {
    await credit(10_000_000n);
    expect(await h.place(accountId, 'a', 6_000_000n, 0n)).toEqual({
      ok: true,
      availableMicros: 4_000_000n,
    });
    expect(await h.place(accountId, 'b', 6_000_000n, 0n)).toEqual({
      ok: false,
      availableMicros: 4_000_000n,
    });
    expect(await h.place(accountId, 'c', 6_000_000n, 2_000_000n)).toEqual({
      ok: true,
      availableMicros: 0n,
    });
    expect(await h.heldMicros(accountId)).toBe(12_000_000n);
  });

  it('never admits more than the balance under heavy concurrency', async () => {
    await credit(10_000_000n);
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) => h.place(accountId, `r${i}`, 1_000_000n, 0n)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(10);
  });

  it('settles the actual debit into the cached balance and frees the hold', async () => {
    await credit(10_000_000n);
    await h.place(accountId, 'a', 6_000_000n, 0n);
    await appendLedger(db, {
      idempotencyKey: 'u1',
      accountId,
      type: 'usage',
      amountMicros: -1_000_000n,
    });
    await h.settle(accountId, 'a', 1_000_000n);
    expect(await h.heldMicros(accountId)).toBe(0n);
    expect((await h.place(accountId, 'b', 9_000_000n, 0n)).ok).toBe(true);
    expect((await h.place(accountId, 'c', 1n, 0n)).ok).toBe(false);
  });

  it('releases holds without debiting, and applies credits to the cache', async () => {
    await credit(1_000_000n);
    await h.place(accountId, 'a', 1_000_000n, 0n);
    await h.release(accountId, 'a');
    await credit(4_000_000n);
    await h.credit(accountId, 4_000_000n);
    expect((await h.place(accountId, 'b', 5_000_000n, 0n)).ok).toBe(true);
  });

  it('rebuilds the cached balance from the ledger when it is missing', async () => {
    await credit(3_000_000n);
    await h.place(accountId, 'a', 1n, 0n);
    await h.release(accountId, 'a');
    await redis.del(`bal:${accountId}`);
    await credit(2_000_000n); // not applied to any cache: it was gone
    expect((await h.place(accountId, 'b', 5_000_000n, 0n)).ok).toBe(true);
  });
});
