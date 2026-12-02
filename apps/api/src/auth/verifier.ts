import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';

/** The verified identity behind a Supabase access token. */
export interface AuthUser {
  userId: string;
  email: string;
  /** Authenticator assurance level: aal2 means the session passed a 2FA challenge. */
  aal: 'aal1' | 'aal2';
  sessionId: string | null;
}

export interface AccessTokenVerifier {
  verify(token: string): Promise<AuthUser>;
}

// Claims documented at https://supabase.com/docs/guides/auth/jwt-fields
const claimsSchema = z.object({
  sub: z.uuid(),
  email: z.string().min(3),
  role: z.literal('authenticated'),
  aal: z.enum(['aal1', 'aal2']),
  session_id: z.string().optional(),
  is_anonymous: z.boolean().optional(),
});

const unauthorized = () =>
  new AppError(401, 'authentication_error', 'Invalid or expired session', {
    code: 'invalid_session',
  });

/**
 * Verifies Supabase Auth access tokens locally against the project's JWKS
 * (asymmetric signing keys, ES256/RS256). Source:
 * https://supabase.com/docs/guides/auth/jwts#verifying-a-jwt-from-supabase
 * https://supabase.com/docs/guides/auth/signing-keys
 */
export function createJwtVerifier(opts: {
  issuer: string;
  keys: JWTVerifyGetKey;
}): AccessTokenVerifier {
  return {
    async verify(token) {
      let payload: unknown;
      try {
        ({ payload } = await jwtVerify(token, opts.keys, {
          issuer: opts.issuer,
          audience: 'authenticated',
          algorithms: ['ES256', 'RS256'],
        }));
      } catch (e) {
        if (e instanceof errors.JWKSTimeout) {
          throw new AppError(503, 'api_error', 'Authentication temporarily unavailable', {
            cause: e,
          });
        }
        throw unauthorized();
      }
      const claims = claimsSchema.safeParse(payload);
      if (!claims.success || claims.data.is_anonymous === true) throw unauthorized();
      return {
        userId: claims.data.sub,
        email: claims.data.email.toLowerCase(),
        aal: claims.data.aal,
        sessionId: claims.data.session_id ?? null,
      };
    },
  };
}

export function createSupabaseVerifier(supabaseUrl: string): AccessTokenVerifier {
  const base = supabaseUrl.replace(/\/+$/, '');
  // Supabase's edge caches the JWKS for 10 minutes; don't cache longer than that.
  const keys = createRemoteJWKSet(new URL(`${base}/auth/v1/.well-known/jwks.json`), {
    timeoutDuration: 5_000,
    cacheMaxAge: 10 * 60 * 1000,
    cooldownDuration: 30_000,
  });
  return createJwtVerifier({ issuer: `${base}/auth/v1`, keys });
}
