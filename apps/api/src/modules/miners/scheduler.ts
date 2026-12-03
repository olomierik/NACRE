import { randomUUID } from 'node:crypto';
import type { RedisClient } from '../../lib/redis.js';
import {
  healthCheckEndpoint,
  listCheckableEndpoints,
  spotCheckEndpoint,
  type MinerServiceDeps,
} from './service.js';

const LOCK_KEY = 'miner-checks:lock';
const CONCURRENCY = 8;

/**
 * Runs health checks for every onboarded miner endpoint each interval, plus a spot check
 * when one is due. Runs in the API process (like the chain indexer); a Redis lock makes
 * sure only one instance does a round, so scaling the API out does not multiply checks.
 */
export function createMinerScheduler(
  deps: MinerServiceDeps & { redis: RedisClient; healthIntervalMs: number; spotIntervalMs: number },
) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  const id = randomUUID();

  async function round(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const got = await deps.redis.set(
        LOCK_KEY,
        id,
        'PX',
        Math.max(1_000, deps.healthIntervalMs - 1_000),
        'NX',
      );
      if (got !== 'OK') return;
      const endpoints = await listCheckableEndpoints(deps.db);
      const queue = [...endpoints];
      const worker = async () => {
        for (let ep = queue.shift(); ep; ep = queue.shift()) {
          try {
            const status = await healthCheckEndpoint(deps, ep);
            const due =
              status === 'active' &&
              (!ep.lastSpotCheckAt ||
                Date.now() - ep.lastSpotCheckAt.getTime() >= deps.spotIntervalMs);
            if (due) await spotCheckEndpoint(deps, ep);
          } catch (err) {
            deps.log?.error({ err, endpoint: ep.id }, 'miner check failed');
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    } catch (err) {
      deps.log?.error({ err }, 'miner check round failed');
    } finally {
      running = false;
    }
  }

  return {
    round,
    start() {
      timer ??= setInterval(() => void round(), deps.healthIntervalMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
