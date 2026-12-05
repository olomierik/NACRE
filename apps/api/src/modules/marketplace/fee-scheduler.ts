import { randomUUID } from 'node:crypto';
import type { Db } from '../../lib/db.js';
import type { Notifier } from '../../lib/notify.js';
import type { RedisClient } from '../../lib/redis.js';
import { settlePending, type FeeDeps } from './fee-service.js';

const LOCK_KEY = 'listing-fee:lock';
export const FEE_ROUND_MS = 60_000;
/** Owners are reminded this long before their paid time runs out. */
export const REMIND_BEFORE_MS = 3 * 86_400_000;

export interface FeeSchedulerDeps extends FeeDeps {
  redis: RedisClient;
  notifier: Notifier;
}

/**
 * Remind owners whose paid listing time ends within 3 days, once per paid-through date
 * (a Redis marker; the email's idempotency key also stops duplicates at Resend).
 */
export async function remindDue(
  deps: { db: Db; redis: RedisClient; notifier: Notifier },
  now = new Date(),
): Promise<number> {
  const due = await deps.db.listing.findMany({
    where: {
      status: 'listed',
      paidThrough: { gt: now, lte: new Date(now.getTime() + REMIND_BEFORE_MS) },
    },
    include: {
      miner: { include: { user: true } },
      provider: { include: { routes: { include: { model: true } } } },
    },
    take: 200,
  });
  let sent = 0;
  for (const l of due) {
    if (!l.paidThrough) continue;
    const marker = `listing-fee:reminded:${l.id}:${String(l.paidThrough.getTime())}`;
    const first = await deps.redis.set(marker, '1', 'PX', REMIND_BEFORE_MS + 86_400_000, 'NX');
    if (first !== 'OK') continue;
    await deps.notifier.listingFeeDue({
      email: l.miner.user.email,
      listingId: l.id,
      modelSlug: l.provider.routes[0]?.model.slug ?? 'your model',
      paidThrough: l.paidThrough,
    });
    sent++;
  }
  return sent;
}

/** Every minute (one API instance at a time): settle payments, send reminders. */
export function createListingFeeScheduler(deps: FeeSchedulerDeps) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  const id = randomUUID();

  async function round(now = new Date()): Promise<void> {
    if (running || !deps.config.payTo) return;
    running = true;
    try {
      const got = await deps.redis.set(LOCK_KEY, id, 'PX', FEE_ROUND_MS - 1_000, 'NX');
      if (got !== 'OK') return;
      const settled = await settlePending(deps, now);
      if (settled > 0) deps.log?.info({ settled }, 'listing fee payments settled');
      await remindDue(deps, now);
    } catch (err) {
      deps.log?.error(
        { err: err instanceof Error ? err.message : 'error' },
        'listing fee round failed',
      );
    } finally {
      running = false;
    }
  }

  return {
    round,
    start() {
      timer ??= setInterval(() => void round(), FEE_ROUND_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
