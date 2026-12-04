import type { Db } from '../lib/db.js';

/** Does this user have at least one verified 2FA factor in Supabase Auth? */
export interface MfaLookup {
  hasVerifiedFactor(userId: string): Promise<boolean>;
}

/**
 * Asks `nacre_private.has_verified_mfa(uuid)`, a SECURITY DEFINER function owned by
 * `postgres` that reads Supabase's auth.mfa_factors (the same check Supabase documents for
 * enforcing MFA in RLS policies: https://supabase.com/docs/guides/auth/auth-mfa).
 *
 * Why a function and not a direct SELECT: on current Supabase projects the `auth` schema is
 * owned by supabase_admin and `postgres` holds USAGE on it without grant option, so it cannot
 * give our `prisma` user access to the schema. A function owned by `postgres` can read the
 * table, and `prisma` only gets EXECUTE on it. The SQL is in docs/SETUP.md §3.
 * Errors propagate, so callers fail closed.
 */
export function createDbMfaLookup(db: Db): MfaLookup {
  return {
    async hasVerifiedFactor(userId) {
      const rows = await db.$queryRaw<{ v: boolean }[]>`
        SELECT nacre_private.has_verified_mfa(${userId}::uuid) AS v`;
      const v = rows[0]?.v;
      if (typeof v !== 'boolean') throw new Error('has_verified_mfa returned no result');
      return v;
    },
  };
}
