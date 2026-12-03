import type { PearlNetwork } from '@nacre/wallet-core';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { authOf } from '../../auth/plugin.js';
import { audit } from '../../lib/audit.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { parseUsdPerPrl } from '../payouts/convert.js';
import { approveBatch, cancelBatch, nextPayoutWeek, prepareBatch } from '../payouts/service.js';
import type { BatchSigner } from '../payouts/signing.js';

export interface AdminPayoutDeps {
  db: Db;
  preHandler: preHandlerAsyncHookHandler[];
  network: PearlNetwork;
  minMicros: bigint;
  holdHours: number;
  confirmations: number;
  ttlHours: number;
  /** Null until PAYOUT_BATCH_SIGNING_KEY and PAYOUT_SIGNER_TOKEN are set. */
  signer: BatchSigner | null;
  hotWalletAddresses: string[];
}

const idParams = z.object({ id: z.uuid() });

/** Admin side of payouts: prepare, review, approve (with the PRL rate) or cancel batches. */
export function adminPayoutRoutes(app: FastifyInstance, deps: AdminPayoutDeps): void {
  const { db } = deps;
  const opts = { preHandler: deps.preHandler };

  async function hotWallet() {
    if (deps.hotWalletAddresses.length === 0) return null;
    const [unspent, tip] = await Promise.all([
      db.chainTxOut.findMany({
        where: { address: { in: deps.hotWalletAddresses }, spentByTxid: null },
        select: { valueGrains: true, coinbase: true, height: true },
      }),
      db.chainBlock.findFirst({ orderBy: { height: 'desc' }, select: { height: true } }),
    ]);
    const tipHeight = tip?.height ?? -1;
    let spendable = 0n;
    let total = 0n;
    for (const o of unspent) {
      total += o.valueGrains;
      const conf = o.height === null ? 0 : tipHeight - o.height + 1;
      if (!o.coinbase || conf >= 100) spendable += o.valueGrains;
    }
    return {
      addresses: deps.hotWalletAddresses,
      totalGrains: total.toString(),
      spendableGrains: spendable.toString(),
    };
  }

  app.get('/api/admin/payouts', opts, async () => {
    const batches = await db.payoutBatch.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { _count: { select: { payouts: true } } },
    });
    return {
      data: {
        config: {
          configured: deps.signer !== null,
          signerPublicKey: deps.signer?.publicKeyBase64 ?? null,
          network: deps.network,
          minPayoutMicros: deps.minMicros.toString(),
          addressHoldHours: deps.holdHours,
          confirmations: deps.confirmations,
          nextBatchAt: nextPayoutWeek(new Date()),
        },
        hotWallet: await hotWallet(),
        batches: batches.map((b) => ({
          id: b.id,
          status: b.status,
          payouts: b._count.payouts,
          totalMicros: b.totalMicros.toString(),
          totalGrains: b.totalGrains?.toString() ?? null,
          usdMicrosPerPrl: b.usdMicrosPerPrl?.toString() ?? null,
          txid: b.txid,
          createdAt: b.createdAt,
          approvedAt: b.approvedAt,
          confirmedAt: b.confirmedAt,
          failureReason: b.failureReason,
        })),
      },
    };
  });

  app.get('/api/admin/payouts/:id', opts, async (req) => {
    const { id } = idParams.parse(req.params);
    const b = await db.payoutBatch.findUnique({
      where: { id },
      include: {
        payouts: {
          orderBy: { createdAt: 'asc' },
          include: { miner: { include: { user: { select: { email: true } } } } },
        },
      },
    });
    if (!b) {
      throw new AppError(404, 'not_found_error', 'Payout batch not found.', {
        code: 'batch_not_found',
      });
    }
    const audits = await db.auditLog.findMany({
      where: { target: id, action: { startsWith: 'payout.' } },
      orderBy: { createdAt: 'asc' },
      select: { action: true, actorUserId: true, meta: true, createdAt: true },
    });
    return {
      data: {
        id: b.id,
        status: b.status,
        totalMicros: b.totalMicros.toString(),
        totalGrains: b.totalGrains?.toString() ?? null,
        usdMicrosPerPrl: b.usdMicrosPerPrl?.toString() ?? null,
        txid: b.txid,
        feeGrains: b.feeGrains?.toString() ?? null,
        failureReason: b.failureReason,
        createdAt: b.createdAt,
        approvedAt: b.approvedAt,
        broadcastAt: b.broadcastAt,
        confirmedAt: b.confirmedAt,
        payouts: b.payouts.map((p) => ({
          id: p.id,
          minerId: p.minerId,
          minerName: p.miner.displayName,
          email: p.miner.user.email,
          address: p.address,
          amountMicros: p.amountMicros.toString(),
          amountGrains: p.amountGrains?.toString() ?? null,
          firstPayout: p.firstPayout,
          status: p.status,
        })),
        history: audits,
      },
    };
  });

  app.post('/api/admin/payouts', opts, async (req) => {
    const r = await prepareBatch(db, {
      minMicros: deps.minMicros,
      holdHours: deps.holdHours,
      createdById: authOf(req).userId,
    });
    if (!r.created && r.reason === 'open_batch') {
      throw new AppError(409, 'invalid_request_error', 'Finish the open batch first.', {
        code: 'open_batch',
        param: r.batchId,
      });
    }
    return { data: r };
  });

  app.post('/api/admin/payouts/:id/approve', opts, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = z
      .object({
        usdPerPrl: z.string().trim().max(32),
        exclude: z.array(z.uuid()).max(500).default([]),
      })
      .strict()
      .parse(req.body);
    if (!deps.signer) {
      throw new AppError(503, 'api_error', 'Payouts are not configured (signer keys missing).', {
        code: 'payouts_not_configured',
      });
    }
    let usdMicrosPerPrl: bigint;
    try {
      usdMicrosPerPrl = parseUsdPerPrl(body.usdPerPrl);
    } catch {
      throw new AppError(
        400,
        'invalid_request_error',
        'Enter the PRL price in USD, e.g. 0.25 (above 0, up to 6 decimals).',
        { param: 'usdPerPrl', code: 'invalid_rate' },
      );
    }
    const { batch, excluded } = await approveBatch(db, {
      batchId: id,
      usdMicrosPerPrl,
      exclude: body.exclude,
      approvedById: authOf(req).userId,
      network: deps.network,
      signer: deps.signer,
      ttlHours: deps.ttlHours,
    });
    await audit(db, req, {
      action: 'payout.batch_approved',
      target: id,
      meta: {
        usdMicrosPerPrl: usdMicrosPerPrl.toString(),
        totalMicros: batch.totalMicros.toString(),
        totalGrains: batch.totalGrains?.toString() ?? null,
        excluded: excluded.map((e) => ({ payoutId: e.payoutId, reason: e.reason })),
      },
    });
    return {
      data: {
        id: batch.id,
        status: batch.status,
        totalGrains: batch.totalGrains?.toString() ?? null,
        excluded,
      },
    };
  });

  app.post('/api/admin/payouts/:id/cancel', opts, async (req) => {
    const { id } = idParams.parse(req.params);
    const batch = await cancelBatch(db, id);
    await audit(db, req, { action: 'payout.batch_cancelled', target: id });
    return { data: { id: batch.id, status: batch.status } };
  });
}
