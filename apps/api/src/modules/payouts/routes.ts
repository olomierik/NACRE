import { createHash, timingSafeEqual } from 'node:crypto';
import type { PearlNetwork } from '@nacre/wallet-core';
import { signerReportSchema } from '@nacre/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import type { PearlRpc } from '../../chain/rpc.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { claimForSigner, nextPayoutWeek, recordSignerReport, unpaidBalances } from './service.js';

export interface PayoutRouteDeps {
  db: Db;
  guards: AuthGuards;
  rpc: PearlRpc | null;
  network: PearlNetwork;
  minMicros: bigint;
  holdHours: number;
  signerToken: string | undefined;
  hotWalletAddresses: string[];
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();

/** The miner's payouts, and the internal endpoints the payout signer calls. */
export function payoutRoutes(app: FastifyInstance, deps: PayoutRouteDeps): void {
  const { db } = deps;
  const read = [deps.guards.requireUser, deps.guards.requireMfa];

  app.get('/api/miner/payouts', { preHandler: read }, async (req) => {
    const miner = await db.miner.findUnique({ where: { userId: authOf(req).userId } });
    if (!miner) {
      throw new AppError(404, 'not_found_error', 'Register as a miner first.', {
        code: 'not_a_miner',
      });
    }
    const [balances, payouts] = await Promise.all([
      unpaidBalances(db, [miner.id]),
      db.payout.findMany({
        where: { minerId: miner.id, status: { not: 'cancelled' } },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { batch: true },
      }),
    ]);
    const holdUntil = miner.payoutAddressChangedAt
      ? new Date(miner.payoutAddressChangedAt.getTime() + deps.holdHours * 3_600_000)
      : null;
    return {
      data: {
        unpaidMicros: (balances.get(miner.id) ?? 0n).toString(),
        minPayoutMicros: deps.minMicros.toString(),
        nextBatchAt: nextPayoutWeek(new Date()),
        holdUntil: holdUntil && holdUntil > new Date() ? holdUntil : null,
        hasAddress: miner.payoutAddress !== null,
        payouts: payouts.map((p) => ({
          id: p.id,
          createdAt: p.createdAt,
          amountMicros: p.amountMicros.toString(),
          amountGrains: p.amountGrains?.toString() ?? null,
          usdMicrosPerPrl: p.batch.usdMicrosPerPrl?.toString() ?? null,
          address: p.address,
          status: p.status,
          txid: p.status === 'broadcast' || p.status === 'confirmed' ? p.batch.txid : null,
          confirmedAt: p.status === 'confirmed' ? p.batch.confirmedAt : null,
        })),
      },
    };
  });

  /** The payout signer's bearer token; compared in constant time, never logged. */
  function requireSigner(req: FastifyRequest): Promise<void> {
    if (!deps.signerToken) {
      throw new AppError(503, 'api_error', 'Payouts are not configured.', {
        code: 'payouts_not_configured',
      });
    }
    const header = req.headers.authorization ?? '';
    const given = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!timingSafeEqual(sha256(given), sha256(deps.signerToken))) {
      throw new AppError(401, 'authentication_error', 'Invalid signer token.', {
        code: 'invalid_signer_token',
      });
    }
    return Promise.resolve();
  }
  const signer = { preHandler: [requireSigner] };

  app.get('/internal/payouts/next', signer, async (_req, reply) => {
    const next = await claimForSigner(db);
    if (!next) return reply.code(204).send();
    return { data: next };
  });

  app.post('/internal/payouts/batches/:id/report', signer, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const report = signerReportSchema.parse(req.body);
    const result = await recordSignerReport(
      { db, rpc: deps.rpc, network: deps.network, hotWalletAddresses: deps.hotWalletAddresses },
      id,
      report,
    );
    req.log.info(
      { batch: id, outcome: report.outcome, status: result.status },
      'payout signer report',
    );
    return { data: result };
  });
}
