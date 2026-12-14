import { parseUsd, usdAmountSchema } from '@aetherpay/core';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x address');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1),
  /** 32 bytes, base64 or hex. Encrypts webhook secrets and facilitator credentials. */
  AETHERPAY_ENCRYPTION_KEY: z.string().min(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** JSON array of facilitators used when a project has none configured. */
  DEFAULT_FACILITATORS: z.string().optional(),
  /** Allow webhook URLs on private networks / plain http (local development only). */
  WEBHOOK_ALLOW_PRIVATE_URLS: bool,
  /** How long an agent authorization stays valid before the agent must sign (seconds). */
  AUTHORIZATION_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(600),
  /** Comma-separated origins allowed by CORS (the dashboard). Empty = none. */
  CORS_ORIGINS: z.string().default(''),
  /** Public dashboard URL, for links in alert messages. */
  DASHBOARD_URL: z.url().default('https://privex.world'),
  /** Run the webhook delivery worker in this process (default true). */
  RUN_WEBHOOK_WORKER: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  // --- Bonded guarantees (contracts on Base) --------------------------------------------
  /** 8453 (Base) or 84532 (Base Sepolia, for testing). */
  BONDED_CHAIN_ID: z.coerce.number().int().default(84532),
  BONDED_REGISTRY: address.optional(),
  BONDED_BOND_VAULT: address.optional(),
  BONDED_MONITOR_STAKING: address.optional(),
  BONDED_SETTLEMENT: address.optional(),
  BONDED_DISPUTE_COURT: address.optional(),
  /** Comma-separated RPC URLs (default: the chain's public RPC). */
  BONDED_RPC_URLS: z.string().default(''),
  /** Relayer wallet key (secret): submits roots, finalizes, sends opted-in claims. */
  RELAYER_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, 'must be a 0x-prefixed 32-byte hex key')
    .optional(),
  /** Run the guarantee worker in this process (default true; run it in one instance only). */
  RUN_GUARANTEE_WORKER: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Charge the 0.75% covered-volume fee (off during the pilot). */
  FEES_ENABLED: bool,
  // --- Skills marketplace ---------------------------------------------------------------
  /** Public URL of this API (OAuth issuer and connector URL). */
  PUBLIC_API_URL: z.url().default('https://api.privex.world'),
  /** Claude API key (secret) for running instruction skills and their checks. */
  SKILLS_ANTHROPIC_API_KEY: z.string().min(1).optional(),
  /** Model that runs instruction skills on the website, extension and checks. */
  SKILLS_MODEL: z.string().min(1).default('claude-opus-5-5'),
  /** Most the Claude key may cost per 24 hours, in USD (shared with the dashboard). */
  SKILLS_DAILY_BUDGET_USD: usdAmountSchema.default('5').transform(parseUsd),
  /** Run the skill re-check worker here (one instance only). */
  RUN_SKILL_WORKER: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
});

export type Env = z.output<typeof envSchema>;

export function loadEnv(raw: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.WEBHOOK_ALLOW_PRIVATE_URLS) {
    throw new Error('WEBHOOK_ALLOW_PRIVATE_URLS must not be enabled in production');
  }
  const d = parsed.data;
  const contracts = [
    d.BONDED_REGISTRY,
    d.BONDED_BOND_VAULT,
    d.BONDED_MONITOR_STAKING,
    d.BONDED_SETTLEMENT,
    d.BONDED_DISPUTE_COURT,
  ];
  if (contracts.some(Boolean) && !contracts.every(Boolean)) {
    throw new Error('Set all five BONDED_* contract addresses, or none');
  }
  if (![8453, 84532].includes(d.BONDED_CHAIN_ID)) {
    throw new Error('BONDED_CHAIN_ID must be 8453 (Base) or 84532 (Base Sepolia)');
  }
  return d;
}
