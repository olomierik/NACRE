import { execFileSync } from 'node:child_process';
import pg from 'pg';

/** Integration tests run against a dedicated database (name must end in `_test`). */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://nacre:nacre@localhost:5432/nacre_test';

/**
 * Minimal stand-in for Supabase's auth.mfa_factors (only the columns we read). On a real
 * Supabase database this table is owned by Supabase Auth.
 */
const AUTH_STUB_SQL = `
  CREATE SCHEMA IF NOT EXISTS auth;
  CREATE TABLE IF NOT EXISTS auth.mfa_factors (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    status text NOT NULL
  );`;

/**
 * Tests truncate tables between cases, so refuse to run against anything that is not
 * clearly a throwaway test database.
 */
export function assertTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests against database "${name}": its name must end in "_test".`,
    );
  }
}

export default async function setup(): Promise<void> {
  assertTestDatabase(TEST_DATABASE_URL);
  // Non-destructive: applies any pending migrations. Tests clean their own rows.
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, DIRECT_URL: TEST_DATABASE_URL },
    stdio: 'pipe',
  });
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(AUTH_STUB_SQL);
  } finally {
    await client.end();
  }
}
