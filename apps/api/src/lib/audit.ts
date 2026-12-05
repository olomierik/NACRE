import type { FastifyRequest } from 'fastify';
import type { Prisma } from '../generated/prisma/client.js';
import type { Db } from './db.js';

type Tx = Pick<Db, 'auditLog'>;

/** Append an audit record. Never put secrets in `meta`. */
export async function audit(
  db: Tx,
  req: FastifyRequest,
  entry: { action: string; accountId?: string; target?: string; meta?: Prisma.InputJsonObject },
): Promise<void> {
  await db.auditLog.create({
    data: {
      action: entry.action,
      actorUserId: req.auth?.userId ?? null,
      accountId: entry.accountId ?? null,
      target: entry.target ?? null,
      meta: entry.meta ?? {},
      ip: req.ip,
    },
  });
}

/** Audit record for something the system did on its own (schedules, the payout signer). */
export async function auditSystem(
  db: Tx,
  entry: { action: string; target?: string; meta?: Prisma.InputJsonObject },
): Promise<void> {
  await db.auditLog.create({
    data: {
      action: entry.action,
      actorUserId: null,
      accountId: null,
      target: entry.target ?? null,
      meta: entry.meta ?? {},
      ip: null,
    },
  });
}
