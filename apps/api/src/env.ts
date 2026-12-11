import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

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
  /** Robinhood Chain RPC for stock and coin prices (default: rate-limited public RPC). */
  ROBINHOOD_RPC_URL: z.url().optional(),
  /** Arbitrum One RPC for coin prices not on Robinhood Chain (default: public RPC). */
  ARBITRUM_RPC_URL: z.url().optional(),
  /** Run the webhook delivery worker in this process (default true). */
  RUN_WEBHOOK_WORKER: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Run the trading bots in this process (default true). */
  RUN_BOTS: z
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
  return parsed.data;
}
