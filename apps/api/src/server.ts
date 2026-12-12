import {
  ARBITRUM_CHAIN_ID,
  FEATURED_SYMBOLS,
  MarketBoard,
  ROBINHOOD_CHAIN_ID,
  SeriesCache,
} from '@aetherpay/core';
import {
  createPrisma,
  LIVE_CHAIN_ID,
  loadEncryptionKey,
  PriceSource,
  viemLiveChain,
} from '@aetherpay/db';
import { parseFacilitatorList, X402_ORG_FACILITATOR } from '@aetherpay/router';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { startBots } from './services/bots.js';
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
  rpcUrls: (id) => prices.rpcUrls(id),
  onError: (symbol, err) => {
    logger.warn(
      { symbol, err: err instanceof Error ? err.message : String(err) },
      'board read failed',
    );
  },
});
void board.refresh();
// Backtest histories: warmed for the featured markets after the board's first pass.
const series = new SeriesCache({ rpcUrls: (id) => prices.rpcUrls(id) });
setTimeout(() => {
  for (const s of FEATURED_SYMBOLS) void series.get(s);
}, 90_000).unref();
setInterval(() => {
  void board.refresh();
}, 60_000).unref();
// Keep them fresh without a visitor paying for the re-read (stale ones are served meanwhile).
setInterval(() => {
  for (const s of FEATURED_SYMBOLS) void series.get(s);
}, 30 * 60_000).unref();

const live = viemLiveChain(prices.rpcUrls(LIVE_CHAIN_ID));
const bots = env.RUN_BOTS ? startBots({ prisma, prices, series, live, logger }) : null;

const app = createApp({
  prisma,
  logger,
  registry,
  authorizationTtlSeconds: env.AUTHORIZATION_TTL_SECONDS,
  prices,
  board,
  series,
  live,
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
  bots?.stop();
  await registry.flush();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
