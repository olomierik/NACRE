import {
  DUST_THRESHOLD,
  decodeTransaction,
  WalletError,
  type PearlNetwork,
} from '@nacre/wallet-core';
import { PAYOUT_BATCH_KIND, type PayoutBatchPayload, type SignerReport } from '@nacre/shared';
import { broadcastTx } from '../../chain/broadcast.js';
import type { PearlRpc } from '../../chain/rpc.js';
import { appendLedger } from '../../billing/ledger.js';
import type { Prisma, PayoutBatchStatus } from '../../generated/prisma/client.js';
import { auditSystem } from '../../lib/audit.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { microsToGrains } from './convert.js';
import type { BatchSigner } from './signing.js';

type Tx = Prisma.TransactionClient;

/** A batch in one of these states is "open": at most one exists at a time. */
export const OPEN_STATUSES: PayoutBatchStatus[] = ['draft', 'approved', 'signing', 'broadcast'];

/** Serialises every change that creates, approves or closes a batch. */
async function lockBatches(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('nacre:payout-batches'))`;
}

const conflict = (message: string, code: string) =>
  new AppError(409, 'invalid_request_error', message, { code });
const notFound = () =>
  new AppError(404, 'not_found_error', 'Payout batch not found.', { code: 'batch_not_found' });

/** Each miner's unpaid balance: the sum of its ledger rows (earnings, payouts, reversals). */
export async function unpaidBalances(
  db: Pick<Db, 'ledgerEntry'>,
  minerIds?: string[],
): Promise<Map<string, bigint>> {
  const rows = await db.ledgerEntry.groupBy({
    by: ['minerId'],
    where: { minerId: minerIds ? { in: minerIds } : { not: null } },
    _sum: { amountMicros: true },
  });
  const out = new Map<string, bigint>();
  for (const r of rows) if (r.minerId) out.set(r.minerId, r._sum.amountMicros ?? 0n);
  return out;
}

/** Most recent Monday 00:00 UTC at or before `now`: the start of the payout week. */
export function payoutWeekStart(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - sinceMonday);
  return d;
}

export function nextPayoutWeek(now: Date): Date {
  const d = payoutWeekStart(now);
  d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

export interface PrepareOptions {
  minMicros: bigint;
  holdHours: number;
  now?: Date;
  /** The admin who asked for it; null for the weekly schedule. */
  createdById?: string | null;
}

export type PrepareResult =
  | { created: true; batchId: string; payouts: number }
  | { created: false; reason: 'open_batch'; batchId: string }
  | { created: false; reason: 'nothing_due' };

/**
 * Prepares a draft batch: one payout per active miner whose unpaid balance is at least
 * `minMicros` and whose payout address was set at least `holdHours` ago. Moves no money.
 */
export async function prepareBatch(db: Db, opts: PrepareOptions): Promise<PrepareResult> {
  const now = opts.now ?? new Date();
  return db.$transaction(async (tx) => {
    await lockBatches(tx);
    const open = await tx.payoutBatch.findFirst({ where: { status: { in: OPEN_STATUSES } } });
    if (open) return { created: false, reason: 'open_batch', batchId: open.id } as const;

    const balances = await unpaidBalances(tx);
    const owed = [...balances].filter(([, micros]) => micros >= opts.minMicros);
    const holdCutoff = new Date(now.getTime() - opts.holdHours * 3_600_000);
    const miners = await tx.miner.findMany({
      where: {
        id: { in: owed.map(([id]) => id) },
        status: 'active',
        payoutAddress: { not: null },
        payoutAddressChangedAt: { lte: holdCutoff },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (miners.length === 0) return { created: false, reason: 'nothing_due' } as const;

    const paidBefore = await tx.payout.findMany({
      where: {
        minerId: { in: miners.map((m) => m.id) },
        status: { in: ['broadcast', 'confirmed'] },
      },
      distinct: ['minerId'],
      select: { minerId: true },
    });
    const veterans = new Set(paidBefore.map((p) => p.minerId));
    const payouts = miners.map((m) => ({
      minerId: m.id,
      amountMicros: balances.get(m.id) ?? 0n,
      address: m.payoutAddress ?? '',
      firstPayout: !veterans.has(m.id),
    }));
    const batch = await tx.payoutBatch.create({
      data: {
        createdAt: now,
        createdById: opts.createdById ?? null,
        totalMicros: payouts.reduce((s, p) => s + p.amountMicros, 0n),
        payouts: { create: payouts },
      },
    });
    await auditSystem(tx, {
      action: 'payout.batch_prepared',
      target: batch.id,
      meta: {
        payouts: payouts.length,
        totalMicros: batch.totalMicros.toString(),
        by: opts.createdById ?? 'schedule',
      },
    });
    return { created: true, batchId: batch.id, payouts: payouts.length } as const;
  });
}

export interface ApproveOptions {
  batchId: string;
  usdMicrosPerPrl: bigint;
  /** Payouts the admin left out. */
  exclude: string[];
  approvedById: string;
  network: PearlNetwork;
  signer: BatchSigner;
  ttlHours: number;
  now?: Date;
}

export interface Exclusion {
  payoutId: string;
  reason: 'admin' | 'miner_suspended' | 'address_changed' | 'balance_changed' | 'dust';
}

/**
 * Approves a draft at the admin's PRL rate: converts each payout to grains, debits each
 * miner's balance (one `payout` ledger row per payout, idempotent), and signs the batch
 * for the payout signer. Payouts that no longer qualify are excluded, with the reason.
 */
export async function approveBatch(db: Db, opts: ApproveOptions) {
  const now = opts.now ?? new Date();
  return db.$transaction(async (tx) => {
    await lockBatches(tx);
    const batch = await tx.payoutBatch.findUnique({
      where: { id: opts.batchId },
      include: { payouts: { include: { miner: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!batch) throw notFound();
    if (batch.status !== 'draft') {
      throw conflict('Only a draft batch can be approved.', 'batch_not_draft');
    }
    const balances = await unpaidBalances(
      tx,
      batch.payouts.map((p) => p.minerId),
    );
    const excluded: Exclusion[] = [];
    const included: {
      id: string;
      minerId: string;
      address: string;
      micros: bigint;
      grains: bigint;
    }[] = [];
    const skip = new Set(opts.exclude);
    for (const p of batch.payouts) {
      const grains = microsToGrains(p.amountMicros, opts.usdMicrosPerPrl);
      const reason: Exclusion['reason'] | null = skip.has(p.id)
        ? 'admin'
        : p.miner.status !== 'active'
          ? 'miner_suspended'
          : p.miner.payoutAddress !== p.address
            ? 'address_changed'
            : (balances.get(p.minerId) ?? 0n) < p.amountMicros
              ? 'balance_changed'
              : grains < DUST_THRESHOLD
                ? 'dust'
                : null;
      if (reason) excluded.push({ payoutId: p.id, reason });
      else
        included.push({
          id: p.id,
          minerId: p.minerId,
          address: p.address,
          micros: p.amountMicros,
          grains,
        });
    }
    if (included.length === 0) {
      throw new AppError(400, 'invalid_request_error', 'No payout in this batch can be paid.', {
        code: 'nothing_to_pay',
      });
    }

    for (const e of excluded) {
      await tx.payout.update({ where: { id: e.payoutId }, data: { status: 'excluded' } });
    }
    for (const p of included) {
      await tx.payout.update({
        where: { id: p.id },
        data: { status: 'approved', amountGrains: p.grains },
      });
      await appendLedger(tx, {
        idempotencyKey: `payout:${p.id}`,
        minerId: p.minerId,
        type: 'payout',
        amountMicros: -p.micros,
        refId: p.id,
        description: `PRL payout (batch ${batch.id})`,
      });
    }

    const totalGrains = included.reduce((s, p) => s + p.grains, 0n);
    const payload: PayoutBatchPayload = {
      v: 1,
      kind: PAYOUT_BATCH_KIND,
      batchId: batch.id,
      network: opts.network,
      approvedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + opts.ttlHours * 3_600_000).toISOString(),
      usdMicrosPerPrl: opts.usdMicrosPerPrl.toString(),
      payouts: included.map((p) => ({ id: p.id, address: p.address, grains: p.grains.toString() })),
      totalGrains: totalGrains.toString(),
    };
    const payloadText = JSON.stringify(payload);
    const updated = await tx.payoutBatch.update({
      where: { id: batch.id },
      data: {
        status: 'approved',
        usdMicrosPerPrl: opts.usdMicrosPerPrl,
        totalMicros: included.reduce((s, p) => s + p.micros, 0n),
        totalGrains,
        payload: payloadText,
        signature: opts.signer.sign(payloadText),
        approvedById: opts.approvedById,
        approvedAt: now,
      },
    });
    return { batch: updated, excluded };
  });
}

/** Discards a draft. Nothing was debited, so nothing is reversed. */
export async function cancelBatch(db: Db, batchId: string) {
  return db.$transaction(async (tx) => {
    await lockBatches(tx);
    const batch = await tx.payoutBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw notFound();
    if (batch.status !== 'draft') {
      throw conflict('Only a draft batch can be cancelled.', 'batch_not_draft');
    }
    await tx.payout.updateMany({ where: { batchId }, data: { status: 'cancelled' } });
    return tx.payoutBatch.update({ where: { id: batchId }, data: { status: 'cancelled' } });
  });
}

/**
 * Marks a batch that never paid as failed and gives every debited payout back to its miner
 * (one `payout_reversal` ledger row each, idempotent). Refused once a transaction may be on
 * the network.
 */
export async function failBatch(db: Db, batchId: string, reason: string) {
  return db.$transaction(async (tx) => {
    await lockBatches(tx);
    const batch = await tx.payoutBatch.findUnique({
      where: { id: batchId },
      include: { payouts: { where: { status: 'approved' } } },
    });
    if (!batch) throw notFound();
    if (batch.status !== 'approved' && batch.status !== 'signing') {
      throw conflict('Only a batch that has not been broadcast can fail.', 'batch_not_failable');
    }
    for (const p of batch.payouts) {
      await appendLedger(tx, {
        idempotencyKey: `payout_reversal:${p.id}`,
        minerId: p.minerId,
        type: 'payout_reversal',
        amountMicros: p.amountMicros,
        refId: p.id,
        description: `Payout not sent (batch ${batch.id})`,
      });
    }
    await tx.payout.updateMany({
      where: { batchId, status: 'approved' },
      data: { status: 'failed' },
    });
    const updated = await tx.payoutBatch.update({
      where: { id: batchId },
      data: { status: 'failed', failureReason: reason.slice(0, 500) },
    });
    await auditSystem(tx, {
      action: 'payout.batch_failed',
      target: batchId,
      meta: { reason: reason.slice(0, 500), reversed: batch.payouts.length },
    });
    return updated;
  });
}

/** The next batch for the payout signer, marked `signing`. Null when none is waiting. */
export async function claimForSigner(db: Db) {
  return db.$transaction(async (tx) => {
    await lockBatches(tx);
    const batch = await tx.payoutBatch.findFirst({
      where: { status: { in: ['approved', 'signing'] } },
      orderBy: { approvedAt: 'asc' },
    });
    if (!batch?.payload || !batch.signature) return null;
    if (batch.status === 'approved') {
      await tx.payoutBatch.update({ where: { id: batch.id }, data: { status: 'signing' } });
      await auditSystem(tx, { action: 'payout.batch_claimed', target: batch.id });
    }
    return { batchId: batch.id, payload: batch.payload, signature: batch.signature };
  });
}

export interface ReportDeps {
  db: Db;
  rpc: PearlRpc | null;
  network: PearlNetwork;
  /** If set, every output that is not a payout must pay one of these (the signer's change). */
  hotWalletAddresses: string[];
}

/** Checks that a signed transaction pays exactly the batch's payouts, and nothing else. */
export function checkPayoutTx(
  rawTxHex: string,
  txid: string,
  payload: PayoutBatchPayload,
  network: PearlNetwork,
  hotWalletAddresses: string[],
): string | null {
  let decoded;
  try {
    decoded = decodeTransaction(rawTxHex, network);
  } catch (e) {
    return e instanceof WalletError ? e.message : 'Not a valid Pearl transaction.';
  }
  if (decoded.txid !== txid) return 'The transaction id does not match the transaction.';
  const remaining = [...decoded.outputs];
  for (const p of payload.payouts) {
    const i = remaining.findIndex((o) => o.address === p.address && o.grains === BigInt(p.grains));
    if (i < 0) return `Payout ${p.id} is missing from the transaction.`;
    remaining.splice(i, 1);
  }
  if (hotWalletAddresses.length > 0) {
    const hot = new Set(hotWalletAddresses);
    if (remaining.some((o) => o.address === null || !hot.has(o.address))) {
      return 'The transaction pays an address that is not a payout or the hot wallet.';
    }
  } else if (remaining.length > 1) {
    return 'The transaction has more than one change output.';
  }
  return null;
}

/**
 * Takes the signer's answer for a batch. A refusal fails the batch (and reverses the
 * debits). A signed transaction is checked against the batch, stored, then broadcast; if
 * the node rejects it the batch fails, and if the node can't be reached the batch stays
 * `signing` so the signer's retry (with the same transaction) completes it.
 */
export async function recordSignerReport(deps: ReportDeps, batchId: string, report: SignerReport) {
  const { db } = deps;
  const batch = await db.payoutBatch.findUnique({ where: { id: batchId } });
  if (!batch?.payload) throw notFound();
  const payload = JSON.parse(batch.payload) as PayoutBatchPayload;

  if (batch.status === 'broadcast' || batch.status === 'confirmed') {
    if (report.outcome === 'signed' && report.txid === batch.txid) {
      return { status: batch.status, txid: batch.txid };
    }
    throw conflict('This batch was already paid with another transaction.', 'batch_already_paid');
  }
  if (batch.status !== 'signing') {
    throw conflict('This batch is not waiting for the signer.', 'batch_not_signing');
  }

  if (report.outcome === 'refused') {
    if (batch.txid) {
      // A transaction for this batch was already handed over and may be on the network:
      // never reverse the debits on the signer's word alone.
      throw conflict('The signer already sent a transaction for this batch.', 'batch_tx_mismatch');
    }
    const failed = await failBatch(
      db,
      batchId,
      `Signer refused (${report.code}): ${report.message}`,
    );
    return { status: failed.status, txid: null };
  }

  if (batch.txid && batch.txid !== report.txid) {
    throw conflict('The signer already sent a different transaction.', 'batch_tx_mismatch');
  }
  const problem = checkPayoutTx(
    report.rawTxHex,
    report.txid,
    payload,
    deps.network,
    deps.hotWalletAddresses,
  );
  if (problem) {
    const failed = await failBatch(db, batchId, `Signed transaction rejected: ${problem}`);
    return { status: failed.status, txid: null };
  }
  // Keep the transaction before relaying it, so it is never lost.
  await db.payoutBatch.update({
    where: { id: batchId },
    data: { txid: report.txid, rawTx: report.rawTxHex, feeGrains: BigInt(report.feeGrains) },
  });
  if (!deps.rpc) {
    throw new AppError(503, 'api_error', 'The Pearl node is not available right now.', {
      code: 'chain_unavailable',
    });
  }
  let result;
  try {
    result = await broadcastTx(deps.rpc, report.rawTxHex);
  } catch {
    throw new AppError(503, 'api_error', 'The Pearl node is not available right now.', {
      code: 'chain_unavailable',
    });
  }
  if (!result.ok) {
    const failed = await failBatch(db, batchId, `Node rejected the transaction: ${result.reason}`);
    return { status: failed.status, txid: null };
  }
  const updated = await db.$transaction(async (tx) => {
    await lockBatches(tx);
    // A concurrent retry of the same report may have finished first.
    const current = await tx.payoutBatch.findUniqueOrThrow({ where: { id: batchId } });
    if (current.status !== 'signing') return current;
    await tx.payout.updateMany({
      where: { batchId, status: 'approved' },
      data: { status: 'broadcast' },
    });
    const b = await tx.payoutBatch.update({
      where: { id: batchId },
      data: { status: 'broadcast', broadcastAt: new Date() },
    });
    await auditSystem(tx, {
      action: 'payout.batch_broadcast',
      target: batchId,
      meta: { txid: report.txid, feeGrains: report.feeGrains, totalGrains: payload.totalGrains },
    });
    return b;
  });
  return { status: updated.status, txid: updated.txid };
}

/**
 * Confirms broadcast batches once their transaction is `confirmations` deep in the indexed
 * chain. A transaction the index does not know (dropped from the mempool) is relayed again.
 */
export async function confirmBroadcastBatches(
  deps: { db: Db; rpc: PearlRpc | null },
  confirmations: number,
): Promise<string[]> {
  const { db } = deps;
  const batches = await db.payoutBatch.findMany({ where: { status: 'broadcast' } });
  if (batches.length === 0) return [];
  const tip = await db.chainBlock.findFirst({
    orderBy: { height: 'desc' },
    select: { height: true },
  });
  const confirmed: string[] = [];
  for (const b of batches) {
    if (!b.txid) continue;
    const out = await db.chainTxOut.findFirst({
      where: { txid: b.txid },
      select: { height: true },
    });
    if (!out) {
      if (deps.rpc && b.rawTx) await broadcastTx(deps.rpc, b.rawTx).catch(() => undefined);
      continue;
    }
    if (out.height === null || !tip || tip.height - out.height + 1 < confirmations) continue;
    await db.$transaction(async (tx) => {
      await tx.payout.updateMany({
        where: { batchId: b.id, status: 'broadcast' },
        data: { status: 'confirmed' },
      });
      await tx.payoutBatch.update({
        where: { id: b.id },
        data: { status: 'confirmed', confirmedAt: new Date() },
      });
      await auditSystem(tx, {
        action: 'payout.batch_confirmed',
        target: b.id,
        meta: { txid: b.txid, height: out.height },
      });
    });
    confirmed.push(b.id);
  }
  return confirmed;
}
