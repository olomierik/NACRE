import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { audit } from '../../lib/audit.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';

export interface AdminMinerDeps {
  db: Db;
  preHandler: preHandlerAsyncHookHandler[];
}

/** Admin view of the compute network: miners, their endpoints, and suspension. */
export function adminMinerRoutes(app: FastifyInstance, deps: AdminMinerDeps): void {
  const { db } = deps;
  const opts = { preHandler: deps.preHandler };

  app.get('/api/admin/miners', opts, async () => {
    const miners = await db.miner.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: {
        user: { select: { email: true } },
        endpoints: {
          orderBy: { createdAt: 'asc' },
          include: { routes: { include: { model: { select: { slug: true } } } } },
        },
      },
    });
    const earned = await db.ledgerEntry.groupBy({
      by: ['minerId'],
      where: { type: 'miner_earning', minerId: { in: miners.map((m) => m.id) } },
      _sum: { amountMicros: true },
    });
    const earnedBy = new Map(earned.map((e) => [e.minerId, e._sum.amountMicros ?? 0n]));
    return {
      data: miners.map((m) => ({
        id: m.id,
        earnedMicros: (earnedBy.get(m.id) ?? 0n).toString(),
        displayName: m.displayName,
        email: m.user.email,
        payoutAddress: m.payoutAddress,
        status: m.status,
        createdAt: m.createdAt,
        endpoints: m.endpoints.map((e) => ({
          id: e.id,
          name: e.name,
          connection: e.connection,
          url: e.connection === 'agent' ? null : e.baseUrl.replace(/\/v1$/, ''),
          // Agent endpoints: set while a socket is open; lastSeenAt is refreshed about every minute.
          agent:
            e.connection === 'agent'
              ? { connectedAt: e.agentConnectedAt, lastSeenAt: e.agentSeenAt }
              : null,
          model: e.routes[0]?.model.slug ?? null,
          status: e.status,
          onboarded: e.onboardedAt !== null,
          trustScore: e.trustScore,
          healthFailures: e.healthFailures,
          lastHealthAt: e.lastHealthAt,
        })),
      })),
    };
  });

  app.post('/api/admin/miners/:id/status', opts, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = z
      .object({
        status: z.enum(['active', 'suspended']),
        reason: z.string().trim().min(3, 'Give a reason (it goes in the audit log)').max(500),
      })
      .strict()
      .parse(req.body);
    const miner = await db.miner.findUnique({ where: { id } });
    if (!miner)
      throw new AppError(404, 'not_found_error', 'Miner not found', { code: 'not_found' });
    await db.$transaction([
      db.miner.update({ where: { id }, data: { status: body.status } }),
      // Suspending stops every endpoint; reinstating requires each to pass onboarding again.
      db.provider.updateMany({
        where: { minerId: id },
        data:
          body.status === 'suspended'
            ? { status: 'suspended' }
            : { status: 'paused', onboardedAt: null, healthFailures: 0 },
      }),
    ]);
    await audit(db, req, {
      action: body.status === 'suspended' ? 'admin.miner.suspend' : 'admin.miner.reinstate',
      target: id,
      meta: { reason: body.reason },
    });
    return { data: { id, status: body.status } };
  });
}
