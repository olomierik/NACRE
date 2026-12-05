import type { FastifyInstance } from 'fastify';
import type { Db } from '../../lib/db.js';
import type { RedisClient } from '../../lib/redis.js';
import { AppError } from '../../lib/errors.js';

export function healthRoutes(app: FastifyInstance, deps: { db: Db; redis: RedisClient }): void {
  // Liveness: the process is up and serving.
  app.get('/health', () => ({
    status: 'ok' as const,
    uptimeSeconds: Math.round(process.uptime()),
  }));

  // Readiness: dependencies reachable.
  app.get('/health/ready', async (req) => {
    try {
      await deps.db.$queryRaw`SELECT 1`;
    } catch (err) {
      req.log.error({ err }, 'readiness: database unreachable');
      throw new AppError(503, 'api_error', 'Database unavailable', { code: 'not_ready' });
    }
    try {
      await deps.redis.ping();
    } catch (err) {
      req.log.error({ err }, 'readiness: redis unreachable');
      throw new AppError(503, 'api_error', 'Redis unavailable', { code: 'not_ready' });
    }
    return { status: 'ready' as const };
  });
}
