import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import type { MfaLookup } from './auth/mfa.js';
import { authDecoratorPlugin, createAuthGuards } from './auth/plugin.js';
import type { AccessTokenVerifier } from './auth/verifier.js';
import type { Env } from './config/env.js';
import type { Db } from './lib/db.js';
import { healthRoutes } from './modules/health/routes.js';
import { keysRoutes } from './modules/keys/routes.js';
import { meRoutes } from './modules/me/routes.js';
import { errorHandlerPlugin } from './plugins/error-handler.js';

/** Header paths that must never reach logs. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

/** Everything the app talks to, injectable so tests can substitute fakes. */
export interface AppDeps {
  env: Env;
  db: Db;
  verifier: AccessTokenVerifier;
  mfa: MfaLookup;
  /** Tests only: capture log output (honours LOG_LEVEL even when NODE_ENV=test). */
  logStream?: { write(msg: string): void };
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env } = deps;
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === 'test' && !deps.logStream ? 'silent' : env.LOG_LEVEL,
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      ...(env.NODE_ENV === 'development' && !deps.logStream
        ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } } }
        : {}),
    },
    // Always generate our own id; client-supplied ids are not trusted (they become
    // idempotency keys for usage/ledger writes later).
    requestIdHeader: false,
    genReqId: () => `req_${randomUUID().replaceAll('-', '')}`,
    bodyLimit: 10 * 1024 * 1024,
    trustProxy: true,
  });

  app.addHook('onSend', async (req, reply) => {
    void reply.header('x-request-id', req.id);
  });

  await app.register(helmet);
  // Dashboard auth is a bearer token (Supabase access token), not a cookie, so the
  // browser never sends credentials implicitly and CSRF does not apply.
  await app.register(cors, {
    origin: env.WEB_ORIGIN,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type'],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  });
  await app.register(errorHandlerPlugin);
  await app.register(authDecoratorPlugin);

  const guards = createAuthGuards(deps.verifier, deps.mfa);
  healthRoutes(app, { db: deps.db });
  meRoutes(app, { db: deps.db, guards, mfa: deps.mfa });
  keysRoutes(app, { db: deps.db, guards });

  app.addHook('onClose', async () => {
    await deps.db.$disconnect();
  });

  return app;
}
