import { existsSync } from 'node:fs';

import { defineConfig } from 'prisma/config';

// Local development: reuse the API's .env so `pnpm db:deploy` works after the quick start.
// Deployments set DATABASE_URL in the environment and have no such file.
if (!process.env.DATABASE_URL && existsSync('../../apps/api/.env')) {
  process.loadEnvFile('../../apps/api/.env');
}

// DATABASE_URL is read lazily so `prisma generate` works without a database.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://localhost:5432/aetherpay',
  },
});
