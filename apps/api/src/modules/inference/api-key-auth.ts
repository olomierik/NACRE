import type { FastifyRequest } from 'fastify';
import { hashApiKey, isApiKeyFormat } from '../../lib/api-keys.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import type { RedisClient } from '../../lib/redis.js';

export interface ApiKeyIdentity {
  /** Null for dashboard playground requests (signed-in session, no API key). */
  apiKeyId: string | null;
  accountId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set on /v1 routes by the API-key guard. */
    apiKey: ApiKeyIdentity | null;
  }
}

/** Cache entry: a live key, or a known-bad hash (so attackers can't hammer the DB). */
type Cached =
  { ok: true; apiKeyId: string; accountId: string; accountStatus: string } | { ok: false };

const CACHE_TTL_S = 60;
export const apiKeyCacheKey = (hash: string) => `apikey:${hash}`;

const invalidKey = () =>
  new AppError(
    401,
    'authentication_error',
    'Incorrect API key provided. You can find your API keys in the Erica CFO Labs dashboard.',
    {
      code: 'invalid_api_key',
    },
  );

export function apiKeyGuard(deps: { db: Db; redis: RedisClient }) {
  async function lookup(hash: string): Promise<Cached> {
    const hit = await deps.redis.get(apiKeyCacheKey(hash));
    if (hit) return JSON.parse(hit) as Cached;
    const row = await deps.db.apiKey.findUnique({
      where: { hash },
      select: { id: true, accountId: true, revokedAt: true, account: { select: { status: true } } },
    });
    const value: Cached =
      row && !row.revokedAt
        ? {
            ok: true,
            apiKeyId: row.id,
            accountId: row.accountId,
            accountStatus: row.account.status,
          }
        : { ok: false };
    await deps.redis.set(apiKeyCacheKey(hash), JSON.stringify(value), 'EX', CACHE_TTL_S);
    return value;
  }

  return async function requireApiKey(req: FastifyRequest): Promise<void> {
    const header = req.headers.authorization;
    const [scheme, token] = header?.split(' ') ?? [];
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new AppError(
        401,
        'authentication_error',
        "You didn't provide an API key. Provide it in the Authorization header using Bearer auth (Authorization: Bearer nk_live_…).",
        { code: 'missing_api_key' },
      );
    }
    if (!isApiKeyFormat(token)) throw invalidKey();

    const found = await lookup(hashApiKey(token));
    if (!found.ok) throw invalidKey();
    if (found.accountStatus !== 'active') {
      throw new AppError(403, 'permission_error', 'This account is suspended.', {
        code: 'account_suspended',
      });
    }
    req.apiKey = { apiKeyId: found.apiKeyId, accountId: found.accountId };

    // Record last use at most once a minute per key, off the request path.
    const first = await deps.redis.set(`apikey:used:${found.apiKeyId}`, '1', 'EX', 60, 'NX');
    if (first === 'OK') {
      deps.db.apiKey
        .update({ where: { id: found.apiKeyId }, data: { lastUsedAt: new Date() } })
        .catch((err: unknown) => {
          req.log.warn({ err }, 'failed to record api key lastUsedAt');
        });
    }
  };
}

/** Called when a key is revoked so the 60s cache can't keep it alive. */
export async function invalidateApiKeyCache(redis: RedisClient, hash: string): Promise<void> {
  await redis.del(apiKeyCacheKey(hash));
}
