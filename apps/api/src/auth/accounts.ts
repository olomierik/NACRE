import type { Account, User } from '../generated/prisma/client.js';
import type { Db } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import type { AuthUser } from './verifier.js';

/**
 * Returns the local user + personal account for a verified Supabase user, creating them
 * on first use. The personal account's id equals the user id, which makes concurrent
 * first requests idempotent.
 */
export async function ensureUserAndAccount(
  db: Db,
  auth: AuthUser,
): Promise<{ user: User; account: Account }> {
  const [user, account] = await db.$transaction([
    db.user.upsert({
      where: { id: auth.userId },
      create: { id: auth.userId, email: auth.email },
      update: { email: auth.email },
    }),
    db.account.upsert({
      where: { id: auth.userId },
      create: { id: auth.userId, ownerUserId: auth.userId, name: 'Personal' },
      update: {},
    }),
  ]);
  if (account.status !== 'active') {
    throw new AppError(403, 'permission_error', 'This account is suspended', {
      code: 'account_suspended',
    });
  }
  return { user, account };
}
