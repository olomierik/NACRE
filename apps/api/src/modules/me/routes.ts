import type { FastifyInstance } from 'fastify';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import type { MfaLookup } from '../../auth/mfa.js';
import type { Db } from '../../lib/db.js';

export function meRoutes(
  app: FastifyInstance,
  deps: { db: Db; guards: AuthGuards; mfa: MfaLookup },
) {
  // Deliberately not behind requireMfa: the dashboard uses it to learn that a 2FA
  // challenge is still needed.
  app.get('/api/me', { preHandler: deps.guards.requireUser }, async (req) => {
    const auth = authOf(req);
    const { user, account } = await ensureUserAndAccount(deps.db, auth);
    const mfaEnrolled = await deps.mfa.hasVerifiedFactor(auth.userId);
    return {
      user: { id: user.id, email: user.email, role: user.role, createdAt: user.createdAt },
      account: { id: account.id, name: account.name, status: account.status },
      mfa: { enrolled: mfaEnrolled, satisfied: !mfaEnrolled || auth.aal === 'aal2', aal: auth.aal },
    };
  });
}
