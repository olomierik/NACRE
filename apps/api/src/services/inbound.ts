/**
 * Inbound payments (someone paid one of the project's endpoints), recorded from seller
 * middleware events or from the hosted facilitator. Idempotent per payment id, and a
 * status never moves backwards (SETTLED stays SETTLED).
 */
import { hostOf, microsToDecimal, requirementToMicros } from '@aetherpay/core';
import { Prisma, type PaymentStatus, type PrismaClient } from '@aetherpay/db';
import { enqueueEvent } from './webhooks.js';

type Db = Prisma.TransactionClient | PrismaClient;

export interface InboundRecord {
  externalId: string;
  status: Extract<PaymentStatus, 'VERIFIED' | 'SETTLED' | 'FAILED'>;
  url: string;
  method?: string | undefined;
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  payer?: string | undefined;
  transaction?: string | undefined;
  facilitatorId?: string | undefined;
  latencyMs?: number | undefined;
  errorReason?: string | undefined;
  occurredAt?: Date | undefined;
}

const RANK: Record<string, number> = { VERIFIED: 1, FAILED: 2, SETTLED: 3 };

export async function recordInbound(
  prisma: PrismaClient,
  projectId: string,
  rec: InboundRecord,
): Promise<{ id: string; status: string; changed: boolean }> {
  try {
    return await prisma.$transaction((tx) => upsertInbound(tx, projectId, rec));
  } catch (err) {
    // Concurrent first insert of the same payment: retry once as an update.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return prisma.$transaction((tx) => upsertInbound(tx, projectId, rec));
    }
    throw err;
  }
}

async function upsertInbound(
  tx: Db,
  projectId: string,
  rec: InboundRecord,
): Promise<{ id: string; status: string; changed: boolean }> {
  const existing = await tx.payment.findUnique({
    where: { projectId_externalId: { projectId, externalId: rec.externalId } },
  });
  if (existing && (RANK[existing.status] ?? 0) >= (RANK[rec.status] ?? 0)) {
    return { id: existing.id, status: existing.status, changed: false };
  }
  const amountMicros =
    requirementToMicros({ network: rec.network, asset: rec.asset, amount: rec.amount }) ?? null;
  const fields = {
    status: rec.status,
    payer: rec.payer ?? existing?.payer ?? null,
    transaction: rec.transaction ?? existing?.transaction ?? null,
    facilitatorId: rec.facilitatorId ?? existing?.facilitatorId ?? null,
    latencyMs: rec.latencyMs ?? existing?.latencyMs ?? null,
    errorReason: rec.status === 'FAILED' ? (rec.errorReason ?? 'failed') : null,
    settledAt: rec.status === 'SETTLED' ? (rec.occurredAt ?? new Date()) : null,
  };
  const payment = existing
    ? await tx.payment.update({ where: { id: existing.id }, data: fields })
    : await tx.payment.create({
        data: {
          ...fields,
          projectId,
          direction: 'INBOUND',
          externalId: rec.externalId,
          url: rec.url.slice(0, 2048),
          host: hostOf(rec.url) ?? '',
          method: (rec.method ?? 'GET').toUpperCase(),
          scheme: rec.scheme,
          network: rec.network,
          asset: rec.asset,
          amount: rec.amount,
          amountMicros,
          payTo: rec.payTo,
          ...(rec.occurredAt ? { createdAt: rec.occurredAt } : {}),
        },
      });

  if (rec.status === 'SETTLED' || rec.status === 'FAILED') {
    await enqueueEvent(
      tx,
      projectId,
      rec.status === 'SETTLED' ? 'payment.settled' : 'payment.failed',
      {
        paymentId: payment.id,
        direction: 'inbound',
        url: payment.url,
        network: payment.network,
        asset: payment.asset,
        payTo: payment.payTo,
        payer: payment.payer,
        amount: payment.amount,
        amountUsd: payment.amountMicros === null ? null : microsToDecimal(payment.amountMicros),
        transaction: payment.transaction,
        facilitatorId: payment.facilitatorId,
        errorReason: payment.errorReason,
      },
    );
  }
  return { id: payment.id, status: payment.status, changed: true };
}
