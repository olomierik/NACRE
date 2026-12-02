import type { FastifyInstance } from 'fastify';

export function healthRoutes(app: FastifyInstance): void {
  // Liveness: the process is up and serving. Readiness (DB/Redis) is added with M2.
  app.get('/health', () => ({
    status: 'ok' as const,
    uptimeSeconds: Math.round(process.uptime()),
  }));
}
