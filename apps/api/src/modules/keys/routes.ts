import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import { generateApiKey } from '../../lib/api-keys.js';
import { audit } from '../../lib/audit.js';
import type { Db } from '../../lib/db.js';
import type { RedisClient } from '../../lib/redis.js';
import { invalidateApiKeyCache } from '../inference/api-key-auth.js';
import { AppError } from '../../lib/errors.js';

export const MAX_ACTIVE_KEYS = 25;

const createKeyBody = z.object({
  name: z.string().trim().min(1, 'Name is required').max(64, 'Name must be at most 64 characters'),
});
const keyParams = z.object({ id: z.uuid('Invalid key id') });

const publicKeyFields = {
  id: true,
  name: true,
  prefix: true,
  lastUsedAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

export function keysRoutes(
  app: FastifyInstance,
  deps: { db: Db; redis: RedisClient; guards: AuthGuards },
) {
  const preHandler = [deps.guards.requireUser, deps.guards.requireMfa];

  app.get('/api/keys', { preHandler }, async (req) => {
    const auth = authOf(req);
    const { account } = await ensureUserAndAccount(deps.db, auth);
    const keys = await deps.db.apiKey.findMany({
      where: { accountId: account.id },
      select: publicKeyFields,
      orderBy: { createdAt: 'desc' },
    });
    return { data: keys };
  });

  app.post('/api/keys', { preHandler }, async (req, reply) => {
    const auth = authOf(req);
    const { name } = createKeyBody.parse(req.body);
    const { account } = await ensureUserAndAccount(deps.db, auth);

    const active = await deps.db.apiKey.count({
      where: { accountId: account.id, revokedAt: null },
    });
    if (active >= MAX_ACTIVE_KEYS) {
      throw new AppError(
        400,
        'invalid_request_error',
        `You can have at most ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`,
        {
          code: 'key_limit_reached',
        },
      );
    }

    const generated = generateApiKey();
    const key = await deps.db.$transaction(async (tx) => {
      const created = await tx.apiKey.create({
        data: {
          accountId: account.id,
          createdByUserId: auth.userId,
          name,
          prefix: generated.prefix,
          hash: generated.hash,
        },
        select: publicKeyFields,
      });
      await audit(tx, req, {
        action: 'api_key.create',
        accountId: account.id,
        target: created.id,
        meta: { name, prefix: created.prefix },
      });
      return created;
    });

    // The only time the secret leaves the server.
    return reply.status(201).send({ data: key, secret: generated.secret });
  });

  app.delete('/api/keys/:id', { preHandler }, async (req) => {
    const auth = authOf(req);
    const { id } = keyParams.parse(req.params);
    const { account } = await ensureUserAndAccount(deps.db, auth);

    const key = await deps.db.$transaction(async (tx) => {
      const existing = await tx.apiKey.findFirst({ where: { id, accountId: account.id } });
      if (!existing) {
        throw new AppError(404, 'not_found_error', 'API key not found', { param: 'id' });
      }
      if (existing.revokedAt) {
        return tx.apiKey.findUniqueOrThrow({ where: { id }, select: publicKeyFields });
      }
      const revoked = await tx.apiKey.update({
        where: { id },
        data: { revokedAt: new Date() },
        select: publicKeyFields,
      });
      // Revoked keys must stop working immediately, not when the auth cache expires.
      await invalidateApiKeyCache(deps.redis, existing.hash);
      await audit(tx, req, {
        action: 'api_key.revoke',
        accountId: account.id,
        target: id,
        meta: { prefix: existing.prefix },
      });
      return revoked;
    });
    return { data: key };
  });
}
