import type { Db } from '../lib/db.js';
import type { RedisClient } from '../lib/redis.js';
import { ledgerBalance } from './ledger.js';

/**
 * Spending holds (ARCHITECTURE "Balance check … place a hold in Redis").
 *
 * Redis keeps, per account, a cached balance (`bal:<id>`, micro-dollars) and the open holds
 * (`holds:<id>`, holdId → "amount:expiresAtMs"). A hold is admitted atomically by one Lua
 * script: available = balance + credit limit − open holds. The Postgres ledger stays the
 * source of truth; the cache is rebuilt from it on a miss and expires every few minutes.
 * Any drift from a crash between "write ledger" and "update cache" errs low (shows less
 * money than there is), never high, so it can't enable overspending.
 */
const BALANCE_TTL_S = 300;
const HOLD_TTL_MS = 15 * 60 * 1000;

const balKey = (a: string) => `bal:${a}`;
const holdsKey = (a: string) => `holds:${a}`;

const HOLD_SCRIPT = `
local bal = redis.call('GET', KEYS[1])
if not bal then return {-1, 0} end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local held = 0
local entries = redis.call('HGETALL', KEYS[2])
for i = 1, #entries, 2 do
  local amt, exp = string.match(entries[i + 1], '^(%-?%d+):(%d+)$')
  if (not amt) or tonumber(exp) < now then
    redis.call('HDEL', KEYS[2], entries[i])
  else
    held = held + tonumber(amt)
  end
end
local amount = tonumber(ARGV[1])
local available = tonumber(bal) + tonumber(ARGV[3]) - held
if available < amount then return {0, available} end
redis.call('HSET', KEYS[2], ARGV[2], ARGV[1] .. ':' .. tostring(now + tonumber(ARGV[4])))
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[4]) + 60000)
return {1, available - amount}
`;

/** Remove a hold and, if the balance is cached, apply the actual debit to it. */
const SETTLE_SCRIPT = `
redis.call('HDEL', KEYS[2], ARGV[1])
if redis.call('EXISTS', KEYS[1]) == 1 and tonumber(ARGV[2]) ~= 0 then
  redis.call('INCRBY', KEYS[1], ARGV[2])
end
return 1
`;

const CREDIT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('INCRBY', KEYS[1], ARGV[1]) end
return 1
`;

export interface HoldResult {
  ok: boolean;
  /** Micro-dollars still spendable (after the hold, if admitted). */
  availableMicros: bigint;
}

export function holds(redis: RedisClient, db: Db) {
  async function loadBalance(accountId: string): Promise<void> {
    const balance = await ledgerBalance(db, accountId);
    await redis.set(balKey(accountId), balance.toString(), 'EX', BALANCE_TTL_S, 'NX');
  }

  return {
    async place(
      accountId: string,
      holdId: string,
      amountMicros: bigint,
      creditLimitMicros: bigint,
    ): Promise<HoldResult> {
      for (let attempt = 0; attempt < 2; attempt++) {
        const [status, available] = (await redis.eval(
          HOLD_SCRIPT,
          2,
          balKey(accountId),
          holdsKey(accountId),
          amountMicros.toString(),
          holdId,
          creditLimitMicros.toString(),
          String(HOLD_TTL_MS),
        )) as [number, number];
        if (status === -1) {
          await loadBalance(accountId);
          continue;
        }
        return { ok: status === 1, availableMicros: BigInt(Math.trunc(available)) };
      }
      throw new Error('Could not load balance into cache');
    },

    /** Call after the ledger debit is committed. `debitMicros` is positive. */
    async settle(accountId: string, holdId: string, debitMicros: bigint): Promise<void> {
      await redis.eval(
        SETTLE_SCRIPT,
        2,
        balKey(accountId),
        holdsKey(accountId),
        holdId,
        (-debitMicros).toString(),
      );
    },

    async release(accountId: string, holdId: string): Promise<void> {
      await redis.eval(SETTLE_SCRIPT, 2, balKey(accountId), holdsKey(accountId), holdId, '0');
    },

    /** Call after a ledger credit (top-up, refund correction…) is committed. */
    async credit(accountId: string, micros: bigint): Promise<void> {
      await redis.eval(CREDIT_SCRIPT, 1, balKey(accountId), micros.toString());
    },

    /** Sum of open holds (for display). */
    async heldMicros(accountId: string): Promise<bigint> {
      const entries = await redis.hgetall(holdsKey(accountId));
      const now = Date.now();
      let total = 0n;
      for (const v of Object.values(entries)) {
        const [amt, exp] = v.split(':');
        if (Number(exp) >= now) total += BigInt(amt ?? '0');
      }
      return total;
    },
  };
}
export type Holds = ReturnType<typeof holds>;
