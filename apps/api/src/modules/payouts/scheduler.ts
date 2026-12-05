import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { PearlRpc } from '../../chain/rpc.js';
import type { Db } from '../../lib/db.js';
import type { RedisClient } from '../../lib/redis.js';
import { confirmBroadcastBatches, payoutWeekStart, prepareBatch } from './service.js';

const LOCK_KEY = 'payouts:lock';
export const PAYOUT_ROUND_MS = 5 * 60_000;

export interface PayoutSchedulerDeps {
  db: Db;
  redis: RedisClient;
  rpc: PearlRpc | null;
  minMicros: bigint;
  holdHours: number;
  confirmations: number;
  log?: FastifyBaseLogger;
}

/**
 * Every few minutes (one API instance at a time, through a Redis lock): prepare this week's
 * draft batch if none was prepared since Monday 00:00 UTC, and confirm broadcast batches.
 * Approving a batch always takes an admin.
 */
export function createPayoutScheduler(deps: PayoutSchedulerDeps) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  const id = randomUUID();

  async function round(now = new Date()): Promise<void> {
    if (running) return;
    running = true;
    try {
      const got = await deps.redis.set(LOCK_KEY, id, 'PX', PAYOUT_ROUND_MS - 1_000, 'NX');
      if (got !== 'OK') return;
      const thisWeek = await deps.db.payoutBatch.count({
        where: { createdAt: { gte: payoutWeekStart(now) } },
      });
      if (thisWeek === 0) {
        const r = await prepareBatch(deps.db, {
          minMicros: deps.minMicros,
          holdHours: deps.holdHours,
          now,
        });
        if (r.created)
          deps.log?.info({ batch: r.batchId, payouts: r.payouts }, 'payout batch prepared');
      }
      await confirmBroadcastBatches(deps, deps.confirmations);
    } catch (err) {
      deps.log?.error({ err }, 'payout round failed');
    } finally {
      running = false;
    }
  }

  return {
    round,
    start() {
      timer ??= setInterval(() => void round(), PAYOUT_ROUND_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
