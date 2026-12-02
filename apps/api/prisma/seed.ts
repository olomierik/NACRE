/**
 * `pnpm db:seed` — idempotent. Users are created by signing up through Supabase Auth;
 * this only grants roles to users that already exist locally.
 *   SEED_ADMIN_EMAILS=a@x.com,b@y.com pnpm db:seed
 * Model/provider catalogue seeding arrives with M3.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb } from '../src/lib/db.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const db = createDb(url);

const log = (msg: string) => process.stdout.write(`[seed] ${msg}\n`);

const adminEmails = (process.env.SEED_ADMIN_EMAILS ?? '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

try {
  for (const email of adminEmails) {
    const { count } = await db.user.updateMany({ where: { email }, data: { role: 'admin' } });
    log(count > 0 ? `granted admin to ${email}` : `no user with email ${email} (sign up first)`);
  }
  log('done');
} finally {
  await db.$disconnect();
}
