import { createPrisma, loadEncryptionKey } from '@aetherpay/db';
import { parseFacilitatorList, X402_ORG_FACILITATOR } from '@aetherpay/router';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadEnv } from './env.js';
import { createLogger } from './logger.js';
import { FacilitatorRegistry } from './services/facilitators.js';
import { installOutboundGuard } from './services/outbound.js';
import { startWebhookWorker } from './services/webhooks.js';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
// Facilitator URLs come from project admins: never let fetch reach internal addresses.
installOutboundGuard({ allowPrivate: env.WEBHOOK_ALLOW_PRIVATE_URLS });
const prisma = createPrisma({ connectionString: env.DATABASE_URL });
const encryptionKey = loadEncryptionKey(env.AETHERPAY_ENCRYPTION_KEY);

const registry = new FacilitatorRegistry({
  prisma,
  encryptionKey,
  logger,
  defaults: env.DEFAULT_FACILITATORS
    ? parseFacilitatorList(env.DEFAULT_FACILITATORS)
    : [X402_ORG_FACILITATOR],
});

const app = createApp({
  prisma,
  logger,
  registry,
  authorizationTtlSeconds: env.AUTHORIZATION_TTL_SECONDS,
  dashboardUrl: env.DASHBOARD_URL,
  corsOrigins: env.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
});

const worker = env.RUN_WEBHOOK_WORKER
  ? startWebhookWorker({
      prisma,
      encryptionKey,
      logger,
      allowPrivateUrls: env.WEBHOOK_ALLOW_PRIVATE_URLS,
      dashboardUrl: env.DASHBOARD_URL,
    })
  : undefined;

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  logger.info({ port: info.port }, 'AetherPay API listening');
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  server.close();
  await worker?.stop();
  await registry.flush();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
