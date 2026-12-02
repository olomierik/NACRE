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
  /** e.g. https://<project-ref>.supabase.co — access tokens are verified against its JWKS. */
  SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  WEB_ORIGIN: z.url(),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  override readonly name = 'EnvError';
}

/**
 * Parse and validate env. Throws EnvError listing the offending variable names and
 * reasons — never their values, which may be secrets.
 */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new EnvError(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
