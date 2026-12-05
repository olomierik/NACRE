import type { FastifyRequest } from 'fastify';
import { authOf } from '../../auth/plugin.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';

/**
 * Admin console access: the user must have the `admin` role (granted only via
 * `pnpm db:seed` with SEED_ADMIN_EMAILS) AND this session must have passed a 2FA challenge.
 * Admins without 2FA are refused, not merely prompted.
 */
export function adminGuard(db: Db) {
  return async function requireAdmin(req: FastifyRequest): Promise<void> {
    const auth = authOf(req);
    const user = await db.user.findUnique({ where: { id: auth.userId }, select: { role: true } });
    if (user?.role !== 'admin') {
      throw new AppError(403, 'permission_error', 'Admin access required.', {
        code: 'admin_required',
      });
    }
    if (auth.aal !== 'aal2') {
      throw new AppError(
        403,
        'permission_error',
        'Sign in with two-factor authentication to use the admin console.',
        { code: 'admin_mfa_required' },
      );
    }
  };
}
