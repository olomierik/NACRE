import { ARBITRUM_CHAIN_ID, MarketBoard, ROBINHOOD_CHAIN_ID } from '@aetherpay/core';
import { createPrisma, loadEncryptionKey, PriceSource } from '@aetherpay/db';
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

const prices = new PriceSource({
  rpcUrls: {
    ...(env.ROBINHOOD_RPC_URL ? { [ROBINHOOD_CHAIN_ID]: env.ROBINHOOD_RPC_URL } : {}),
    ...(env.ARBITRUM_RPC_URL ? { [ARBITRUM_CHAIN_ID]: env.ARBITRUM_RPC_URL } : {}),
  },
});
// Landing-page market board: warmed at boot, refreshed every minute, one feed at a time.
const board = new MarketBoard({
  rpcFor: (id) => prices.rpcFor(id),
  onError: (symbol, err) => {
    logger.warn(
      { symbol, err: err instanceof Error ? err.message : String(err) },
      'board read failed',
    );
  },
});
void board.refresh();
setInterval(() => {
  void board.refresh();
}, 60_000).unref();

const app = createApp({
  prisma,
  logger,
  registry,
  authorizationTtlSeconds: env.AUTHORIZATION_TTL_SECONDS,
  prices,
  board,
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
