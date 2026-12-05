import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import type { MfaLookup } from './auth/mfa.js';
import { authDecoratorPlugin, createAuthGuards } from './auth/plugin.js';
import type { AccessTokenVerifier } from './auth/verifier.js';
import type { Env } from './config/env.js';
import type { Db } from './lib/db.js';
import { holds as makeHolds } from './billing/holds.js';
import { createStripePayments, type Payments } from './billing/payments.js';
import { billingRoutes } from './modules/billing/routes.js';
import { encodeMasterKey } from './lib/crypto/master-key.js';
import { createResendSender } from './lib/email.js';
import { emailNotifier, logNotifier, type Notifier } from './lib/notify.js';
import type { RedisClient } from './lib/redis.js';
import { byokRoutes } from './modules/byok/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { catalogCache, type CatalogCache } from './modules/inference/catalog.js';
import { adminAccountRoutes } from './modules/admin/account-routes.js';
import { adminCatalogRoutes } from './modules/admin/catalog-routes.js';
import { adminGuard } from './modules/admin/guard.js';
import { adminMinerRoutes } from './modules/admin/miner-routes.js';
import { adminPayoutRoutes } from './modules/admin/payout-routes.js';
import { payoutRoutes } from './modules/payouts/routes.js';
import { createBatchSigner } from './modules/payouts/signing.js';
import { minerRoutes } from './modules/miners/routes.js';
import { createAgentHub, type AgentHub } from './modules/agents/hub.js';
import { agentRoutes } from './modules/agents/routes.js';
import {
  createEthPrice,
  createEvmReader,
  type EthPrice,
  type EvmReader,
} from './modules/marketplace/evm.js';
import { usdStringToMicros } from './modules/marketplace/fee.js';
import { listingFeeRoutes } from './modules/marketplace/fee-routes.js';
import type { FeeConfig } from './modules/marketplace/fee-service.js';
import { marketplaceRoutes } from './modules/marketplace/routes.js';
import { poolRoutes } from './modules/pool/routes.js';
import { modelsRoutes } from './modules/models/routes.js';
import { usageRoutes } from './modules/usage/routes.js';
import { walletRoutes } from './modules/wallet/routes.js';
import { pearlRpcFromEnv } from './chain/from-env.js';
import type { PearlRpc } from './chain/rpc.js';
import { inferenceRoutes } from './modules/inference/routes.js';
import { statsStore } from './modules/inference/stats-store.js';
import { keysRoutes } from './modules/keys/routes.js';
import { meRoutes } from './modules/me/routes.js';
import { errorHandlerPlugin } from './plugins/error-handler.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** WebSockets of connected miner agents (M13); the miner scheduler uses it too. */
    agents: AgentHub;
    /** Product emails; schedulers in server.ts send through it too. */
    notifier: Notifier;
  }
}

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
  redis: RedisClient;
  /** Optional: tests pass one to invalidate between cases. */
  catalog?: CatalogCache;
  /** Optional: defaults to logging notifications. */
  notifier?: Notifier;
  /** Optional: defaults to Stripe when STRIPE_SECRET_KEY is set, else billing is disabled. */
  payments?: Payments | null;
  /** Pearl node RPC; defaults to one built from PEARL_RPC_URL (null = chain features off). */
  chainRpc?: PearlRpc | null;
  verifier: AccessTokenVerifier;
  mfa: MfaLookup;
  /** Listing fee chain reader and ETH price (M19); default to Robinhood Chain and Coinbase. */
  listingFee?: { evm: EvmReader | null; price: EthPrice };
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
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type'],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  });
  await app.register(errorHandlerPlugin);
  await app.register(authDecoratorPlugin);
  app.decorateRequest('apiKey', null);

  const guards = createAuthGuards(deps.verifier, deps.mfa);
  const notifier =
    deps.notifier ??
    (env.RESEND_API_KEY
      ? emailNotifier(
          createResendSender({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }),
          app.log,
          env.WEB_ORIGIN,
        )
      : logNotifier(app.log));
  app.decorate('notifier', notifier);
  healthRoutes(app, { db: deps.db, redis: deps.redis });
  meRoutes(app, { db: deps.db, guards, mfa: deps.mfa });
  keysRoutes(app, { db: deps.db, redis: deps.redis, guards });
  const masterKey = encodeMasterKey(env.NACRE_MASTER_KEY);
  const feeConfig = listingFeeConfig(env);
  const catalog =
    deps.catalog ??
    catalogCache(deps.db, undefined, { requirePaidListings: feeConfig.payTo !== null });
  byokRoutes(app, { db: deps.db, guards, catalog, masterKey });
  const holds = makeHolds(deps.redis, deps.db);
  const payments =
    deps.payments !== undefined
      ? deps.payments
      : env.STRIPE_SECRET_KEY
        ? createStripePayments(
            env.STRIPE_SECRET_KEY,
            env.STRIPE_WEBHOOK_SECRET,
            env.STRIPE_API_BASE,
          )
        : null;
  billingRoutes(app, { env, db: deps.db, holds, guards, payments });
  modelsRoutes(app, { db: deps.db, guards, catalog });
  const adminPre = [guards.requireUser, adminGuard(deps.db)];
  adminCatalogRoutes(app, { env, db: deps.db, catalog, masterKey, preHandler: adminPre });
  adminAccountRoutes(app, { db: deps.db, redis: deps.redis, holds, preHandler: adminPre });
  adminMinerRoutes(app, { db: deps.db, preHandler: adminPre });
  const agents = await createAgentHub({ redis: deps.redis, log: app.log });
  app.decorate('agents', agents);
  const allowPrivate = env.MINER_ALLOW_PRIVATE_URLS === 'true';
  minerRoutes(app, {
    db: deps.db,
    notifier,
    holdHours: env.PAYOUT_ADDRESS_HOLD_HOURS,
    marketplaceFeeBps: env.MINER_NETWORK_FEE_BPS + env.MARKETPLACE_COMMISSION_BPS,
    redis: deps.redis,
    guards,
    masterKey,
    network: env.PEARL_NETWORK,
    allowPrivate,
    agents,
    publicUrl: env.API_PUBLIC_URL,
  });
  await agentRoutes(app, {
    db: deps.db,
    redis: deps.redis,
    hub: agents,
    network: env.PEARL_NETWORK,
    minerDeps: { db: deps.db, masterKey, allowPrivate, log: app.log, agents },
    images: { agent: env.AGENT_IMAGE, miner: env.AGENT_MINER_IMAGE, node: env.AGENT_NODE_IMAGE },
    publicUrl: env.API_PUBLIC_URL,
  });
  usageRoutes(app, { db: deps.db, guards });
  marketplaceRoutes(app, { db: deps.db, requirePaid: feeConfig.payTo !== null });
  poolRoutes(app, {
    db: deps.db,
    guards,
    stratumUrl: env.POOL_STRATUM_URL ?? null,
    feeBps: env.POOL_FEE_BPS,
  });
  listingFeeRoutes(app, {
    db: deps.db,
    config: feeConfig,
    ...(deps.listingFee ?? listingFeeClients(env)),
    log: app.log,
    guards,
    adminPreHandler: adminPre,
  });
  const chainRpc = deps.chainRpc !== undefined ? deps.chainRpc : pearlRpcFromEnv(env);
  // Batches can be signed (and so approved) only when the signer can also authenticate.
  const batchSigner =
    env.PAYOUT_BATCH_SIGNING_KEY && env.PAYOUT_SIGNER_TOKEN
      ? createBatchSigner(env.PAYOUT_BATCH_SIGNING_KEY)
      : null;
  adminPayoutRoutes(app, {
    db: deps.db,
    preHandler: adminPre,
    network: env.PEARL_NETWORK,
    minMicros: env.PAYOUT_MIN_MICROS,
    holdHours: env.PAYOUT_ADDRESS_HOLD_HOURS,
    confirmations: env.PAYOUT_CONFIRMATIONS,
    ttlHours: env.PAYOUT_BATCH_TTL_HOURS,
    signer: batchSigner,
    hotWalletAddresses: env.PAYOUT_HOT_WALLET_ADDRESSES,
  });
  payoutRoutes(app, {
    db: deps.db,
    guards,
    rpc: chainRpc,
    network: env.PEARL_NETWORK,
    minMicros: env.PAYOUT_MIN_MICROS,
    holdHours: env.PAYOUT_ADDRESS_HOLD_HOURS,
    signerToken: env.PAYOUT_SIGNER_TOKEN,
    hotWalletAddresses: env.PAYOUT_HOT_WALLET_ADDRESSES,
  });
  walletRoutes(app, {
    db: deps.db,
    redis: deps.redis,
    rpc: chainRpc,
    network: env.PEARL_NETWORK,
    ratePerMinute: env.WALLET_RATE_LIMIT_RPM,
  });
  inferenceRoutes(app, {
    env,
    db: deps.db,
    redis: deps.redis,
    catalog,
    stats: statsStore(deps.redis),
    masterKey,
    notifier,
    holds,
    guards,
    agents,
  });

  app.addHook('onClose', async () => {
    await agents.close();
    chainRpc?.close();
    await deps.db.$disconnect();
    // quit() lets in-flight commands (e.g. post-stream stats) finish first.
    await deps.redis.quit().catch(() => {
      deps.redis.disconnect();
    });
  });

  return app;
}

/** Listing-fee settings from env (M19). */
export function listingFeeConfig(env: Env): FeeConfig {
  return {
    payTo: env.LISTING_FEE_ADDRESS?.toLowerCase() ?? null,
    chainId: env.ROBINHOOD_CHAIN_ID,
    feeUsdMicros: env.LISTING_FEE_USD_MICROS,
    periodDays: env.LISTING_FEE_PERIOD_DAYS,
    quoteMinutes: env.LISTING_FEE_QUOTE_MINUTES,
    minAgeSeconds: env.LISTING_FEE_MIN_AGE_SECONDS,
  };
}

/** Robinhood Chain reader (only when the fee is on) and the ETH/USD price source. */
export function listingFeeClients(env: Env): { evm: EvmReader | null; price: EthPrice } {
  return {
    evm: env.LISTING_FEE_ADDRESS ? createEvmReader({ url: env.ROBINHOOD_RPC_URL }) : null,
    price: createEthPrice({}, usdStringToMicros),
  };
}
