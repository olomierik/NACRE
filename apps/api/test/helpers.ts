import { randomUUID } from 'node:crypto';
import { apiErrorBodySchema, type ApiErrorBody } from '@nacre/shared';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { buildApp, type AppDeps } from '../src/app.js';
import type { Payments } from '../src/billing/payments.js';
import type { PearlRpc } from '../src/chain/rpc.js';
import { createDbMfaLookup } from '../src/auth/mfa.js';
import { createJwtVerifier } from '../src/auth/verifier.js';
import { parseEnv, type Env } from '../src/config/env.js';
import { createDb, type Db } from '../src/lib/db.js';
import { createRedis, type RedisClient } from '../src/lib/redis.js';
import { catalogCache, type CatalogCache } from '../src/modules/inference/catalog.js';
import { assertTestDatabase, TEST_DATABASE_URL } from './global-setup.js';

export const TEST_SUPABASE_URL = 'https://test-project.supabase.co';
export const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;
export const TEST_MASTER_KEY_B64 = Buffer.alloc(32, 42).toString('base64');

export function testEnv(overrides: Partial<Record<keyof Env, string>> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: 'redis://localhost:6379/1',
    WEB_ORIGIN: 'http://localhost:3000',
    SUPABASE_URL: TEST_SUPABASE_URL,
    NACRE_MASTER_KEY: TEST_MASTER_KEY_B64,
    ...overrides,
  });
}

/** An ES256 key pair standing in for the Supabase project's signing key. */
const { privateKey, publicKey } = await generateKeyPair('ES256');
const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'ES256' };
export const testJwks = createLocalJWKSet({ keys: [publicJwk] });

export interface TokenOpts {
  sub?: string;
  email?: string;
  aal?: 'aal1' | 'aal2';
  issuer?: string;
  audience?: string;
  role?: string;
  isAnonymous?: boolean;
  expiresIn?: string;
}

/** Mint an access token shaped like Supabase's (claims per docs/jwt-fields). */
export async function signToken(opts: TokenOpts = {}): Promise<string> {
  return new SignJWT({
    email: opts.email ?? 'dev@example.com',
    role: opts.role ?? 'authenticated',
    aal: opts.aal ?? 'aal1',
    session_id: randomUUID(),
    is_anonymous: opts.isAnonymous ?? false,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setSubject(opts.sub ?? randomUUID())
    .setIssuer(opts.issuer ?? TEST_ISSUER)
    .setAudience(opts.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(privateKey);
}

import type { Notifier } from '../src/lib/notify.js';

/** Every notification the app tried to send, tagged with its kind. */
export type Notification =
  | ({ kind: 'provider_key_invalid' } & Parameters<Notifier['providerKeyInvalid']>[0])
  | ({ kind: 'payout_address_changed' } & Parameters<Notifier['payoutAddressChanged']>[0])
  | ({ kind: 'listing_fee_due' } & Parameters<Notifier['listingFeeDue']>[0]);

export interface TestApp {
  notifications: Notification[];
  app: FastifyInstance;
  db: Db;
  redis: RedisClient;
  catalog: CatalogCache;
  logs: string[];
}

export async function buildTestApp(
  opts: {
    envOverrides?: Partial<Record<keyof Env, string>>;
    captureLogs?: boolean;
    payments?: Payments | null;
    chainRpc?: PearlRpc | null;
    /** Share a Redis namespace with another test app (two API instances). */
    redisPrefix?: string;
    /** Listing fee chain reader and ETH price fakes (M19). */
    listingFee?: AppDeps['listingFee'];
  } = {},
): Promise<TestApp> {
  const env = testEnv(opts.envOverrides);
  const db = createDb(env.DATABASE_URL);
  // Each test app gets its own Redis key namespace.
  const redis = createRedis(env.REDIS_URL, opts.redisPrefix ?? `test:${randomUUID()}:`);
  // Same rule as the app: with a fee address set, only paid listings route.
  const catalog = catalogCache(db, 0, {
    requirePaidListings: env.LISTING_FEE_ADDRESS !== undefined,
  });
  const logs: string[] = [];
  const notifications: Notification[] = [];
  const deps: AppDeps = {
    notifier: {
      providerKeyInvalid: (n) => {
        notifications.push({ kind: 'provider_key_invalid', ...n });
        return Promise.resolve();
      },
      payoutAddressChanged: (n) => {
        notifications.push({ kind: 'payout_address_changed', ...n });
        return Promise.resolve();
      },
      listingFeeDue: (n) => {
        notifications.push({ kind: 'listing_fee_due', ...n });
        return Promise.resolve();
      },
    },
    env,
    db,
    redis,
    catalog,
    verifier: createJwtVerifier({ issuer: TEST_ISSUER, keys: testJwks }),
    mfa: createDbMfaLookup(db),
    payments: opts.payments ?? null,
    chainRpc: opts.chainRpc ?? null,
    listingFee: opts.listingFee ?? {
      evm: null,
      price: () => Promise.reject(new Error('no price in tests')),
    },
    ...(opts.captureLogs ? { logStream: { write: (m: string) => void logs.push(m) } } : {}),
  };
  const app = await buildApp(deps);
  return { app, db, redis, catalog, logs, notifications };
}

export async function resetDb(db: Db): Promise<void> {
  assertTestDatabase(TEST_DATABASE_URL);
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE pool_payouts, pool_blocks, pool_shares, payouts, payout_batches, miner_checks, miners, chain_txouts, chain_blocks, ledger_entries, usage_events, stripe_events, audit_logs, api_keys, provider_credentials, account_settings, accounts, users, provider_models, model_aliases, models, providers, auth.mfa_factors RESTART IDENTITY CASCADE',
  );
}

export async function enrollVerifiedFactor(db: Db, userId: string): Promise<void> {
  await db.$executeRaw`INSERT INTO auth.mfa_factors (user_id, status) VALUES (${userId}::uuid, 'verified')`;
}

/** Parse a response body as an OpenAI-shaped error (fails the test if it isn't one). */
export function errorOf(res: { body: string }): ApiErrorBody['error'] {
  return apiErrorBodySchema.parse(JSON.parse(res.body)).error;
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
