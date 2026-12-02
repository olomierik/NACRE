import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/lib/db.js';
import { TEST_DATABASE_URL } from './global-setup.js';

// Supabase exposes the public schema through its Data API: every table we create there
// must have row level security enabled (with no policies, client roles get nothing).
let db: Db;
beforeAll(() => {
  db = createDb(TEST_DATABASE_URL);
});
afterAll(async () => {
  await db.$disconnect();
});

describe('row level security', () => {
  it('is enabled on every table in the public schema', async () => {
    const rows = await db.$queryRaw<{ relname: string; relrowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname`;
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });
});
