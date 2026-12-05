import { ewma, newCircuit, recordOutcome, type CircuitState, type RouteStats } from '@nacre/router';
import type { RedisClient } from '../../lib/redis.js';

interface StoredStats {
  ewmaTtftMs: number | null;
  circuit: CircuitState;
}

const statsKey = (p: string, m: string) => `stats:${p}:${m}`;
const inflightKey = (p: string, m: string) => `inflight:${p}:${m}`;
const STATS_TTL_S = 24 * 3600;

/**
 * Router stats in Redis, shared by all API instances: EWMA time-to-first-token, circuit
 * breaker state and in-flight counts per (provider, model). Updates are
 * read-modify-write; occasional lost updates under heavy concurrency are acceptable for
 * routing heuristics.
 */
export function statsStore(redis: RedisClient) {
  return {
    /** Snapshot stats for many routes in one round trip. */
    async snapshot(
      pairs: { providerId: string; modelId: string }[],
      now: number,
    ): Promise<Map<string, RouteStats>> {
      const out = new Map<string, RouteStats>();
      if (pairs.length === 0) return out;
      const keys = pairs.flatMap((p) => [
        statsKey(p.providerId, p.modelId),
        inflightKey(p.providerId, p.modelId),
      ]);
      const values = await redis.mget(...keys);
      pairs.forEach((p, i) => {
        const raw = values[i * 2];
        const stored = raw ? (JSON.parse(raw) as StoredStats) : null;
        out.set(`${p.providerId}/${p.modelId}`, {
          ewmaTtftMs: stored?.ewmaTtftMs ?? null,
          circuit: stored?.circuit ?? newCircuit(now),
          inFlight: Number(values[i * 2 + 1] ?? 0),
        });
      });
      return out;
    },

    async record(
      providerId: string,
      modelId: string,
      outcome: { success: boolean; ttftMs?: number },
      now: number,
    ) {
      const key = statsKey(providerId, modelId);
      const raw = await redis.get(key);
      const prev: StoredStats = raw
        ? (JSON.parse(raw) as StoredStats)
        : { ewmaTtftMs: null, circuit: newCircuit(now) };
      const next: StoredStats = {
        ewmaTtftMs:
          outcome.ttftMs === undefined ? prev.ewmaTtftMs : ewma(prev.ewmaTtftMs, outcome.ttftMs),
        circuit: recordOutcome(prev.circuit, outcome.success, now),
      };
      await redis.set(key, JSON.stringify(next), 'EX', STATS_TTL_S);
    },

    async acquire(providerId: string, modelId: string): Promise<() => Promise<void>> {
      const key = inflightKey(providerId, modelId);
      await redis.multi().incr(key).expire(key, 600).exec();
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await redis.decr(key);
      };
    },
  };
}
export type StatsStore = ReturnType<typeof statsStore>;
