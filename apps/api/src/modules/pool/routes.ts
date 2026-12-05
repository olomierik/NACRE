import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import { grainsToPrl } from '../../chain/amount.js';
import type { Db } from '../../lib/db.js';

/**
 * Nacre mining pool (M20): public pool stats and each miner's own shares and payouts. The
 * pool (apps/pool, Go) writes these tables; miners are paid in each block's coinbase, so
 * these are a record of what the chain paid, not balances.
 */
export interface PoolRouteDeps {
  db: Db;
  guards: AuthGuards;
  /** Public Stratum URL; null when the pool is not offered. */
  stratumUrl: string | null;
  feeBps: number;
  /** Cache lifetime for the public stats (default 30 s). */
  ttlMs?: number;
}

/** pearld chaincfg CoinbaseMaturity: 100 on every network (node/chaincfg/params.go @81327bd). */
export const COINBASE_MATURITY = 100;

const HOUR = 3_600_000;

export interface PoolBlockView {
  height: number;
  hash: string;
  reward: string;
  status: string;
  foundAt: Date;
}

export interface PoolStats {
  enabled: boolean;
  stratumUrl: string | null;
  feeBps: number;
  coinbaseMaturity: number;
  workers1h: number;
  miners1h: number;
  shares1h: number;
  blocksFound: number;
  blocks: PoolBlockView[];
}

const blockView = (b: {
  height: number;
  hash: string;
  rewardGrains: bigint;
  status: string;
  createdAt: Date;
}): PoolBlockView => ({
  height: b.height,
  hash: b.hash,
  reward: grainsToPrl(b.rewardGrains),
  status: b.status,
  foundAt: b.createdAt,
});

export async function poolStats(
  db: Db,
  deps: Pick<PoolRouteDeps, 'stratumUrl' | 'feeBps'>,
  now = new Date(),
): Promise<PoolStats> {
  const since = new Date(now.getTime() - HOUR);
  const [active, shares1h, blocksFound, blocks] = await Promise.all([
    db.poolShare.groupBy({
      by: ['address', 'worker'],
      where: { createdAt: { gte: since } },
    }),
    db.poolShare.count({ where: { createdAt: { gte: since } } }),
    db.poolBlock.count({ where: { status: { in: ['accepted', 'mature'] } } }),
    db.poolBlock.findMany({
      where: { status: { in: ['accepted', 'mature', 'orphaned'] } },
      orderBy: { height: 'desc' },
      take: 20,
    }),
  ]);
  return {
    enabled: deps.stratumUrl !== null,
    stratumUrl: deps.stratumUrl,
    feeBps: deps.feeBps,
    coinbaseMaturity: COINBASE_MATURITY,
    workers1h: active.length,
    miners1h: new Set(active.map((a) => a.address)).size,
    shares1h,
    blocksFound,
    blocks: blocks.map(blockView),
  };
}

export function poolRoutes(app: FastifyInstance, deps: PoolRouteDeps): void {
  const { db } = deps;
  const ttl = deps.ttlMs ?? 30_000;
  let cached: { at: number; data: Promise<PoolStats> } | null = null;

  app.get('/api/pool', async () => {
    const now = Date.now();
    if (!cached || now - cached.at > ttl) {
      const data = poolStats(db, deps);
      cached = { at: now, data };
      data.catch(() => {
        cached = null;
      });
    }
    return { data: await cached.data };
  });

  const read = [deps.guards.requireUser, deps.guards.requireMfa];

  /** The signed-in miner's pool activity, by their payout address. */
  app.get('/api/miner/pool', { preHandler: read }, async (req: FastifyRequest) => {
    const miner = await db.miner.findUnique({ where: { userId: authOf(req).userId } });
    const address = miner?.payoutAddress ?? null;
    const base = {
      enabled: deps.stratumUrl !== null,
      stratumUrl: deps.stratumUrl,
      feeBps: deps.feeBps,
      address,
    };
    if (!address) return { data: { ...base, workers: [], payouts: [], totals: null } };

    const now = Date.now();
    const [workers1h, workers24h, payouts, mature, pending] = await Promise.all([
      db.poolShare.groupBy({
        by: ['worker'],
        where: { address, createdAt: { gte: new Date(now - HOUR) } },
        _count: { _all: true },
      }),
      db.poolShare.groupBy({
        by: ['worker'],
        where: { address, createdAt: { gte: new Date(now - 24 * HOUR) } },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      db.poolPayout.findMany({
        where: { address, block: { status: { in: ['accepted', 'mature', 'orphaned'] } } },
        include: { block: true },
        orderBy: { block: { height: 'desc' } },
        take: 50,
      }),
      db.poolPayout.aggregate({
        where: { address, block: { status: 'mature' } },
        _sum: { grains: true },
      }),
      db.poolPayout.aggregate({
        where: { address, block: { status: 'accepted' } },
        _sum: { grains: true },
      }),
    ]);
    const lastHour = new Map(workers1h.map((w) => [w.worker, w._count._all]));
    return {
      data: {
        ...base,
        workers: workers24h
          .map((w) => ({
            worker: w.worker,
            shares1h: lastHour.get(w.worker) ?? 0,
            shares24h: w._count._all,
            lastShareAt: w._max.createdAt,
          }))
          .sort((a, b) => a.worker.localeCompare(b.worker)),
        payouts: payouts.map((p) => ({
          height: p.block.height,
          hash: p.block.hash,
          amount: grainsToPrl(p.grains),
          status: p.block.status,
          foundAt: p.block.createdAt,
        })),
        totals: {
          mature: grainsToPrl(mature._sum.grains ?? 0n),
          maturing: grainsToPrl(pending._sum.grains ?? 0n),
        },
      },
    };
  });
}
