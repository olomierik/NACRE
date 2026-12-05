import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db.js';
import { bearer, buildTestApp, resetDb, signToken } from './helpers.js';

const STRATUM = 'stratum+tcp://pool.ericacfo.com:3333';
const ADDR = 'prl1pminer0000000000000000000000000000000000000000000000000000';
const OTHER = 'prl1pother0000000000000000000000000000000000000000000000000000';

let app: FastifyInstance;
let db: Db;
let jwt: string;

beforeAll(async () => {
  ({ app, db } = await buildTestApp({ envOverrides: { POOL_STRATUM_URL: STRATUM } }));
});
beforeEach(async () => {
  await resetDb(db);
  jwt = await signToken({ sub: randomUUID(), email: 'ada@miner.test', aal: 'aal2' });
});
afterAll(async () => {
  await app.close();
});

let seq = 0;
async function share(address: string, worker: string, minutesAgo: number) {
  seq++;
  await db.poolShare.create({
    data: {
      address,
      worker,
      work: '1000',
      shareBits: 0x1e010000n,
      height: 100,
      headerHash: `h${String(seq)}`,
      createdAt: new Date(Date.now() - minutesAgo * 60_000),
    },
  });
}

async function block(height: number, status: 'accepted' | 'mature' | 'orphaned' | 'rejected') {
  return db.poolBlock.create({
    data: {
      height,
      hash: `b${String(height)}`,
      rewardGrains: 5_000_000_000n,
      feeGrains: 500_000_000n,
      finderAddress: ADDR,
      finderWorker: 'rig-1',
      status,
      payouts: {
        create: [
          { address: ADDR, grains: 3_000_000_000n },
          { address: OTHER, grains: 1_500_000_000n },
        ],
      },
    },
  });
}

describe('mining pool (M20)', () => {
  it('shows public pool stats without addresses', async () => {
    await share(ADDR, 'rig-1', 5);
    await share(ADDR, 'rig-2', 10);
    await share(OTHER, 'default', 20);
    await share(OTHER, 'default', 120); // outside the last hour
    await block(10, 'mature');
    await block(11, 'accepted');
    await block(12, 'rejected');
    const res = await app.inject({ method: 'GET', url: '/api/pool' });
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: Record<string, unknown> }>().data;
    expect(data).toMatchObject({
      enabled: true,
      stratumUrl: STRATUM,
      feeBps: 1000,
      coinbaseMaturity: 100,
      workers1h: 3,
      miners1h: 2,
      shares1h: 3,
      blocksFound: 2,
    });
    expect(data.blocks).toEqual([
      expect.objectContaining({ height: 11, reward: '50', status: 'accepted' }),
      expect.objectContaining({ height: 10, status: 'mature' }),
    ]);
    expect(res.body).not.toContain(ADDR);
  });

  it('shows a miner their own workers and coinbase payouts', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/miner',
          headers: bearer(jwt),
          payload: { displayName: 'Ada GPUs' },
        })
      ).statusCode,
    ).toBe(201);
    const empty = await app.inject({ method: 'GET', url: '/api/miner/pool', headers: bearer(jwt) });
    expect(empty.json<{ data: unknown }>().data).toMatchObject({ address: null, workers: [] });

    await db.miner.updateMany({ data: { payoutAddress: ADDR } });
    await share(ADDR, 'rig-1', 5);
    await share(ADDR, 'rig-1', 300);
    await share(OTHER, 'default', 5);
    await block(10, 'mature');
    await block(11, 'accepted');
    await block(12, 'orphaned');
    const res = await app.inject({ method: 'GET', url: '/api/miner/pool', headers: bearer(jwt) });
    expect(res.statusCode).toBe(200);
    const data = res.json<{
      data: { workers: unknown[]; payouts: Array<{ height: number }>; totals: unknown };
    }>().data;
    expect(data.workers).toEqual([
      expect.objectContaining({ worker: 'rig-1', shares1h: 1, shares24h: 2 }),
    ]);
    expect(data.payouts.map((p) => p.height)).toEqual([12, 11, 10]);
    expect(data.totals).toEqual({ mature: '30', maturing: '30' });
    expect(res.body).not.toContain(OTHER);

    expect((await app.inject({ method: 'GET', url: '/api/miner/pool' })).statusCode).toBe(401);
  });

  it('refuses negative or zero amounts in the database', async () => {
    await expect(
      db.poolBlock.create({
        data: {
          height: 1,
          hash: 'bad',
          rewardGrains: 0n,
          feeGrains: 0n,
          finderAddress: ADDR,
          finderWorker: 'w',
        },
      }),
    ).rejects.toThrow();
  });
});
