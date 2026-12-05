import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

// Local dev: load the repo-root .env (real env vars win).
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Migrations need a direct/session connection (port 5432 on Supabase), not the
    // transaction pooler. https://supabase.com/docs/guides/database/prisma
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '',
  },
});
