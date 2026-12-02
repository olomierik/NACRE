import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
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
  const db = createDb(env.DATABASE_URL);
  const app = await buildApp({
    env,
    db,
    redis: createRedis(env.REDIS_URL),
    verifier: createSupabaseVerifier(env.SUPABASE_URL),
    mfa: createDbMfaLookup(db),
  });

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
