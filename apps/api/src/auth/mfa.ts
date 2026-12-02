import type { Db } from '../lib/db.js';

/** Does this user have at least one verified 2FA factor in Supabase Auth? */
export interface MfaLookup {
  hasVerifiedFactor(userId: string): Promise<boolean>;
}

/**
 * Reads Supabase's auth.mfa_factors table, the same check Supabase documents for
 * enforcing MFA in RLS policies:
 * https://supabase.com/docs/guides/auth/auth-mfa (restrictive policy on auth.mfa_factors).
 * The database user must have `SELECT` on auth.mfa_factors (see docs/SETUP.md).
 * Errors propagate, so callers fail closed.
 */
export function createDbMfaLookup(db: Db): MfaLookup {
  return {
    async hasVerifiedFactor(userId) {
      const rows = await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM auth.mfa_factors
        WHERE user_id = ${userId}::uuid AND status = 'verified'`;
      return (rows[0]?.n ?? 0n) > 0n;
    },
  };
}
