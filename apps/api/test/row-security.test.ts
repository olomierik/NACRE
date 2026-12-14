import { expect, it } from 'vitest';
import { db } from './helpers.js';

it('row-level security is on for every table', async () => {
  // Without it, Supabase's Data API serves the table to anyone with the public key.
  const open = await db().$queryRaw<{ name: string }[]>`
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`;
  expect(open.map((t) => t.name)).toEqual([]);
});
