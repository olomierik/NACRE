import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from 'fastify';
import fp from 'fastify-plugin';
import { AppError } from '../lib/errors.js';
import type { MfaLookup } from './mfa.js';
import type { AccessTokenVerifier, AuthUser } from './verifier.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireUser`; null on unauthenticated routes. */
    auth: AuthUser | null;
  }
}

export interface AuthGuards {
  /** Requires a valid Supabase access token in `Authorization: Bearer …`. */
  requireUser: preHandlerAsyncHookHandler;
  /**
   * Requires that a user with 2FA enrolled has completed it in this session (aal2).
   * Without this, a stolen password alone (aal1 token) could call the API directly.
   */
  requireMfa: preHandlerAsyncHookHandler;
}

function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

export function createAuthGuards(verifier: AccessTokenVerifier, mfa: MfaLookup): AuthGuards {
  return {
    async requireUser(req: FastifyRequest, _reply: FastifyReply) {
      const token = bearerToken(req);
      if (!token) {
        throw new AppError(401, 'authentication_error', 'Missing bearer token', {
          code: 'missing_session',
        });
      }
      req.auth = await verifier.verify(token);
    },
    async requireMfa(req: FastifyRequest, _reply: FastifyReply) {
      const auth = req.auth;
      if (!auth) throw new AppError(401, 'authentication_error', 'Not authenticated');
      if (auth.aal === 'aal2') return;
      if (await mfa.hasVerifiedFactor(auth.userId)) {
        throw new AppError(403, 'permission_error', 'Two-factor verification required', {
          code: 'mfa_required',
        });
      }
    },
  };
}

export const authDecoratorPlugin = fp((app: FastifyInstance) => {
  app.decorateRequest('auth', null);
});

/** The authenticated user on a route guarded by `requireUser`. */
export function authOf(req: FastifyRequest): AuthUser {
  if (!req.auth) throw new Error('authOf() used on a route without requireUser');
  return req.auth;
}
