import { z } from 'zod';

/**
 * All configuration comes from environment variables, validated here at boot.
 * Never log the parsed env object: later milestones add secrets to it.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Runtime connection. On Supabase: transaction pooler (port 6543) with ?pgbouncer=true. */
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Migrations only (direct/session connection, port 5432). Falls back to DATABASE_URL. */
  DIRECT_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  /**
   * Database timeouts. The defaults (Prisma's own for transactions) suit an API in the same
   * region as its database; raise them when the database is far away, e.g. local development
   * against a hosted Supabase project on another continent, where opening a connection and
   * starting a transaction can take over 2 s.
   */
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  DB_TX_MAX_WAIT_MS: z.coerce.number().int().positive().default(2_000),
  DB_TX_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  /** e.g. https://<project-ref>.supabase.co — access tokens are verified against its JWKS. */
  SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  /**
   * Redis client timeouts. The defaults suit a Redis next to the API; raise them for a hosted
   * Redis far away (e.g. Upstash over TLS from another continent), where connecting alone can
   * take ~2 s and commands sent during connect would otherwise time out at boot.
   */
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  REDIS_COMMAND_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
  WEB_ORIGIN: z.url(),
  /**
   * Base64-encoded 32-byte master key for envelope encryption of provider keys.
   * Generate with: openssl rand -base64 32. Keep in a secrets manager / KMS.
   */
  NACRE_MASTER_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of exactly 32 bytes'),
  /** Requests per minute allowed per API key and per account (token bucket). */
  RATE_LIMIT_RPM_PER_KEY: z.coerce.number().int().positive().default(600),
  RATE_LIMIT_RPM_PER_ACCOUNT: z.coerce.number().int().positive().default(1200),
  /**
   * BYOK platform fee per plan, in basis points of the equivalent token value at our list
   * price (100 = 1 %). Founder decision (PRODUCT.md "BYOK platform fee"); 0 until set.
   */
  BYOK_FEE_BPS_FREE: z.coerce.number().int().min(0).max(10_000).default(0),
  BYOK_FEE_BPS_PRO: z.coerce.number().int().min(0).max(10_000).default(0),
  BYOK_FEE_BPS_TEAM: z.coerce.number().int().min(0).max(10_000).default(0),
  /** BYOK requests included per calendar month, per plan (0 = unlimited). Founder decision. */
  BYOK_MONTHLY_REQUESTS_FREE: z.coerce.number().int().min(0).default(0),
  BYOK_MONTHLY_REQUESTS_PRO: z.coerce.number().int().min(0).default(0),
  BYOK_MONTHLY_REQUESTS_TEAM: z.coerce.number().int().min(0).default(0),
  /** Stripe (billing). Optional: without a secret key, checkout endpoints return 503. */
  STRIPE_SECRET_KEY: z.string().startsWith('sk_').optional(),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
  /** Stripe Price ids for the monthly BYOK plans (prices live in Stripe, not in code). */
  STRIPE_PRICE_PRO: z.string().startsWith('price_').optional(),
  STRIPE_PRICE_TEAM: z.string().startsWith('price_').optional(),
  /**
   * Development/test only: send Stripe API calls to a local mock (e.g. stripe-mock) instead
   * of api.stripe.com. Refused in production.
   */
  STRIPE_API_BASE: z.url().optional(),
  /**
   * Pearl chain (wallet API + indexer). Optional: without PEARL_RPC_URL the /wallet routes
   * return 503 and the indexer does not start. Network names from pearld chaincfg.
   */
  PEARL_NETWORK: z.enum(['mainnet', 'testnet', 'testnet2', 'regtest']).default('regtest'),
  PEARL_RPC_URL: z.url({ protocol: /^https?$/ }).optional(),
  PEARL_RPC_USER: z.string().optional(),
  PEARL_RPC_PASS: z.string().optional(),
  /** Path to pearld's rpc.cert (PEM) to pin its self-signed TLS certificate. */
  PEARL_RPC_CERT: z.string().optional(),
  /** Per-IP limit for the public /wallet API. */
  WALLET_RATE_LIMIT_RPM: z.coerce.number().int().positive().default(120),
  /** Run the chain indexer in this process (default on when PEARL_RPC_URL is set). */
  PEARL_INDEXER: z.enum(['on', 'off']).default('on'),
  /** Run miner health and spot checks in this process (one instance at a time, Redis lock). */
  MINER_CHECKS: z.enum(['on', 'off']).default('on'),
  /**
   * Development/tests only: let miner endpoints use http:// and private addresses. Refused
   * in production, where the SSRF guard must stay on (modules/miners/net.ts).
   */
  MINER_ALLOW_PRIVATE_URLS: z.enum(['true', 'false']).default('false'),
  MINER_HEALTH_INTERVAL_MS: z.coerce.number().int().min(5_000).default(30_000),
  MINER_SPOT_INTERVAL_MS: z.coerce.number().int().min(60_000).default(600_000),
  /**
   * Share of a model's requests offered to miners when platform providers also serve it, in
   * basis points (ARCHITECTURE "Routing": start at 10 %). Miner-only models ignore it.
   */
  MINER_SHARE_BPS: z.coerce.number().int().min(0).max(10_000).default(1_000),
  /**
   * Nacre's network fee on miner-served requests, in basis points of what the developer
   * pays; the miner earns the rest. PRODUCT.md targets 10–15 %: founder decision.
   */
  MINER_NETWORK_FEE_BPS: z.coerce.number().int().min(0).max(10_000).default(1_500),
  /**
   * GPU marketplace commission on the owner's price, basis points (founder decision
   * 2026-12-03: 5 %), charged on top of MINER_NETWORK_FEE_BPS (founder, 2026-12-04).
   */
  MARKETPLACE_COMMISSION_BPS: z.coerce.number().int().min(0).max(10_000).default(500),
  /**
   * GPU marketplace listing fee (M19), paid in ETH on Robinhood Chain. Off unless
   * LISTING_FEE_ADDRESS (a public 0x address; its keys stay offline) is set; with it on,
   * listings route only while paid. Founder decision 2026-12-04: 5 USD a month.
   */
  LISTING_FEE_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x address')
    .optional(),
  LISTING_FEE_USD_MICROS: z.coerce.bigint().positive().default(5_000_000n),
  LISTING_FEE_PERIOD_DAYS: z.coerce.number().int().min(1).max(366).default(30),
  LISTING_FEE_QUOTE_MINUTES: z.coerce
    .number()
    .int()
    .min(5)
    .max(24 * 60)
    .default(30),
  /**
   * A payment is settled once its block is this old: past posting to Ethereum and Ethereum
   * finality (https://docs.robinhood.com/chain/transaction-finality: ~13 min after posting).
   */
  LISTING_FEE_MIN_AGE_SECONDS: z.coerce.number().int().min(0).default(1_200),
  /**
   * Robinhood Chain JSON-RPC. The public endpoint is rate-limited and "not recommended for
   * production" (https://docs.robinhood.com/chain/connecting); use a provider URL there.
   * May contain a provider key: never logged.
   */
  ROBINHOOD_RPC_URL: z
    .url({ protocol: /^https?$/ })
    .default('https://rpc.mainnet.chain.robinhood.com'),
  /** 4663 mainnet, 46630 testnet (https://docs.robinhood.com/chain/connecting). */
  ROBINHOOD_CHAIN_ID: z.coerce.number().int().positive().default(4663),
  LISTING_FEE_CHECKS: z.enum(['on', 'off']).default('on'),
  /**
   * Nacre mining pool (M20), shown on /pool and in the miner console. The pool itself is
   * apps/pool (Go); these only describe it. Unset POOL_STRATUM_URL = pool not offered.
   */
  POOL_STRATUM_URL: z
    .string()
    .regex(/^stratum\+(tcp|ssl|tls):\/\/[^\s/]+$/, 'must look like stratum+tcp://host:port')
    .optional(),
  /** Must match the pool's own POOL_FEE_BPS (founder decision 2026-12-03: 10 %). */
  POOL_FEE_BPS: z.coerce.number().int().min(0).max(5_000).default(1_000),
  /** Paid-plan (premium) traffic only goes to miners with at least this trust score (0–1). */
  MINER_PREMIUM_MIN_TRUST: z.coerce.number().min(0).max(1).default(0.5),
  /**
   * Miner agent (M13). Images the installer runs on a GPU box. Founder decision: always the
   * latest published images (the box re-pulls daily). Pearl's images are its official GHCR
   * releases (pearl@88b0d21 .github/workflows/miner_docker_release.yml, blockchain_release.yml).
   */
  AGENT_IMAGE: z.string().min(1).default('ghcr.io/olomierik/nacre-agent:latest'),
  AGENT_MINER_IMAGE: z
    .string()
    .min(1)
    .default('ghcr.io/pearl-research-labs/pearl/vllm-miner:latest'),
  AGENT_NODE_IMAGE: z.string().min(1).default('ghcr.io/pearl-research-labs/pearl/pearld:latest'),
  /** Public base URL of this API, used in the agent install command (default: the request's). */
  API_PUBLIC_URL: z.url().optional(),
  /**
   * Miner payouts (M12). The weekly schedule prepares a draft batch each Monday (UTC) of
   * every active miner owed at least PAYOUT_MIN_MICROS whose payout address is older than
   * PAYOUT_ADDRESS_HOLD_HOURS; an admin approves it with the PRL rate.
   */
  PAYOUTS: z.enum(['on', 'off']).default('on'),
  PAYOUT_MIN_MICROS: z.coerce.bigint().min(1n).default(10_000_000n),
  PAYOUT_ADDRESS_HOLD_HOURS: z.coerce
    .number()
    .int()
    .min(0)
    .max(24 * 30)
    .default(48),
  PAYOUT_CONFIRMATIONS: z.coerce.number().int().min(1).max(1_000).default(6),
  /** Hours an approved batch stays payable; the signer refuses it after that. */
  PAYOUT_BATCH_TTL_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 14)
    .default(72),
  /**
   * The payout signer (apps/payout-signer) authenticates with this bearer token, and checks
   * every batch against the Ed25519 public key of PAYOUT_BATCH_SIGNING_KEY (a base64
   * 32-byte seed). Without both, payouts can be prepared and approved but not paid.
   */
  PAYOUT_SIGNER_TOKEN: z.string().min(32).optional(),
  PAYOUT_BATCH_SIGNING_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be a base64 32-byte seed')
    .optional(),
  /** Public addresses of the signer's hot wallet, so admins see its balance (optional). */
  PAYOUT_HOT_WALLET_ADDRESSES: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean),
    ),
  /**
   * Product emails (payout address changes, rejected BYOK keys) through Resend. Optional:
   * without a key they are only logged. EMAIL_FROM's domain must be verified in Resend.
   */
  RESEND_API_KEY: z.string().startsWith('re_').optional(),
  EMAIL_FROM: z.string().min(3).default('Erica CFO Labs <no-reply@ericacfo.com>'),
  /** Optional error reporting and tracing (read by src/observability/instrument.ts). */
  SENTRY_DSN: z.url().optional(),
  SENTRY_ENVIRONMENT: z.string().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  OTEL_SERVICE_NAME: z.string().optional(),
  /** Allowed custom top-up range, in US cents. */
  TOPUP_MIN_CENTS: z.coerce.number().int().positive().default(500),
  TOPUP_MAX_CENTS: z.coerce.number().int().positive().default(100_000),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  override readonly name = 'EnvError';
}

/**
 * Parse and validate env. Throws EnvError listing the offending variable names and
 * reasons — never their values, which may be secrets.
 */
/**
 * A blank value (`KEY=` in a .env file, as `.env.example` ships optional settings) means
 * "not set": optional settings stay off and defaults apply. Without this, blanks fail
 * validation (`z.url()`) or, worse, `z.coerce.number()` silently turns them into 0.
 */
function withoutBlanks(source: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value.trim() !== '') out[key] = value;
  }
  return out;
}

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const cleaned = withoutBlanks(source);
  // Container hosts (Railway, Fly, Render…) say which port to listen on through PORT.
  if (cleaned.API_PORT === undefined && cleaned.PORT !== undefined) cleaned.API_PORT = cleaned.PORT;
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new EnvError(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  if (result.data.MINER_NETWORK_FEE_BPS + result.data.MARKETPLACE_COMMISSION_BPS > 10_000) {
    throw new EnvError(
      'Invalid environment: MINER_NETWORK_FEE_BPS + MARKETPLACE_COMMISSION_BPS exceeds 10000',
    );
  }
  if (result.data.NODE_ENV === 'production' && result.data.STRIPE_API_BASE) {
    throw new EnvError(
      'Invalid environment configuration:\n  - STRIPE_API_BASE: not allowed in production',
    );
  }
  if (result.data.NODE_ENV === 'production' && result.data.MINER_ALLOW_PRIVATE_URLS === 'true') {
    throw new EnvError(
      'Invalid environment configuration:\n  - MINER_ALLOW_PRIVATE_URLS: not allowed in production',
    );
  }
  return result.data;
}
