import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp, listingFeeClients, listingFeeConfig } from './app.js';
import { pearlRpcFromEnv } from './chain/from-env.js';
import { createIndexer } from './chain/indexer.js';
import { encodeMasterKey } from './lib/crypto/master-key.js';
import { createListingFeeScheduler } from './modules/marketplace/fee-scheduler.js';
import { createMinerScheduler } from './modules/miners/scheduler.js';
import { createPayoutScheduler } from './modules/payouts/scheduler.js';
import { createDbMfaLookup } from './auth/mfa.js';
import { createSupabaseVerifier } from './auth/verifier.js';
import { EnvError, parseEnv } from './config/env.js';
import { createDb } from './lib/db.js';
import { createRedis } from './lib/redis.js';

// Local dev convenience: load the repo-root .env if present. Real environment
// variables take precedence over the file.
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

async function main(): Promise<void> {
  const env = parseEnv();
  const db = createDb(env.DATABASE_URL, {
    connectTimeoutMs: env.DB_CONNECT_TIMEOUT_MS,
    txMaxWaitMs: env.DB_TX_MAX_WAIT_MS,
    txTimeoutMs: env.DB_TX_TIMEOUT_MS,
  });
  const chainRpc = pearlRpcFromEnv(env);
  const redis = createRedis(env.REDIS_URL, undefined, {
    connectTimeoutMs: env.REDIS_CONNECT_TIMEOUT_MS,
    commandTimeoutMs: env.REDIS_COMMAND_TIMEOUT_MS,
  });
  const app = await buildApp({
    env,
    db,
    redis,
    verifier: createSupabaseVerifier(env.SUPABASE_URL),
    mfa: createDbMfaLookup(db),
    chainRpc,
  });

  if (chainRpc && env.PEARL_INDEXER === 'on') {
    // Never index a different chain than the one addresses are validated for.
    const info = await chainRpc.call<{ chain: string }>('getblockchaininfo');
    if (info.chain !== env.PEARL_NETWORK) {
      throw new EnvError(
        `PEARL_NETWORK is ${env.PEARL_NETWORK} but the node at PEARL_RPC_URL is on ${info.chain}`,
      );
    }
    const indexer = createIndexer({ db, rpc: chainRpc, log: app.log });
    indexer.start();
    app.addHook('onClose', () => {
      indexer.stop();
    });
  }

  if (env.MINER_CHECKS === 'on') {
    const miners = createMinerScheduler({
      db,
      redis,
      masterKey: encodeMasterKey(env.NACRE_MASTER_KEY),
      allowPrivate: env.MINER_ALLOW_PRIVATE_URLS === 'true',
      log: app.log,
      agents: app.agents,
      healthIntervalMs: env.MINER_HEALTH_INTERVAL_MS,
      spotIntervalMs: env.MINER_SPOT_INTERVAL_MS,
    });
    miners.start();
    app.addHook('onClose', () => {
      miners.stop();
    });
  }

  if (env.PAYOUTS === 'on') {
    const payouts = createPayoutScheduler({
      db,
      redis,
      rpc: chainRpc,
      minMicros: env.PAYOUT_MIN_MICROS,
      holdHours: env.PAYOUT_ADDRESS_HOLD_HOURS,
      confirmations: env.PAYOUT_CONFIRMATIONS,
      log: app.log,
    });
    payouts.start();
    app.addHook('onClose', () => {
      payouts.stop();
    });
  }

  if (env.LISTING_FEE_ADDRESS && env.LISTING_FEE_CHECKS === 'on') {
    // Settles listing-fee payments and sends renewal reminders (M19).
    const fees = createListingFeeScheduler({
      db,
      redis,
      ...listingFeeClients(env),
      config: listingFeeConfig(env),
      notifier: app.notifier,
      log: app.log,
    });
    fees.start();
    app.addHook('onClose', () => {
      fees.stop();
    });
  }

  const shutdown = (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        app.log.error({ err }, 'error during shutdown');
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    shutdown('SIGTERM');
  });

  await app.listen({ host: env.API_HOST, port: env.API_PORT });
}

main().catch((err: unknown) => {
  // Logger may not exist yet (e.g. invalid env), so write directly to stderr.
  const msg =
    err instanceof EnvError
      ? err.message
      : err instanceof Error
        ? (err.stack ?? err.message)
        : String(err);
  process.stderr.write(`${msg}\n`);
  process.exit(1);
});
