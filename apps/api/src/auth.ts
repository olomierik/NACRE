import { apiKeyKind, hashApiKey, looksLikeApiKey } from '@aetherpay/core';
import type { PrismaClient } from '@aetherpay/db';
import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';

export interface AuthContext {
  apiKeyId: string;
  projectId: string;
  kind: 'server' | 'agent';
  agentId: string | null;
}

export interface AppVariables {
  auth: AuthContext;
  requestId: string;
}

export type AppContext = Context<{ Variables: AppVariables }>;

/**
 * Bearer API key authentication. Keys are looked up by SHA-256 hash; the key itself is
 * never stored. `lastUsedAt` is updated at most once a minute per key.
 */
export function requireApiKey(
  prisma: PrismaClient,
  kind: 'server' | 'agent',
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const header = c.req.header('authorization') ?? '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const key = match?.[1];
    if (!key || !looksLikeApiKey(key)) {
      throw new HTTPException(401, { message: 'Missing or malformed API key' });
    }
    if (apiKeyKind(key) !== kind) {
      throw new HTTPException(403, {
        message:
          kind === 'agent'
            ? 'This endpoint needs an agent key (ap_ak_…)'
            : 'This endpoint needs a server key (ap_sk_…)',
      });
    }
    const row = await prisma.apiKey.findUnique({
      where: { hash: hashApiKey(key) },
      select: {
        id: true,
        projectId: true,
        agentId: true,
        kind: true,
        revokedAt: true,
        lastUsedAt: true,
      },
    });
    if (!row || row.revokedAt)
      throw new HTTPException(401, { message: 'Invalid or revoked API key' });
    if (kind === 'agent' && !row.agentId)
      throw new HTTPException(401, { message: 'Invalid API key' });

    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
      void prisma.apiKey
        .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }
    c.set('auth', { apiKeyId: row.id, projectId: row.projectId, kind, agentId: row.agentId });
    await next();
  };
}
