/**
 * Outbound (agent) payments: authorize = evaluate policies and reserve budget atomically.
 *
 * Concurrency: every authorization for a project takes a row lock on the Project inside
 * one transaction, so two concurrent requests cannot both pass a limit that only one of
 * them fits under. Reservations (AUTHORIZED rows) count against limits until the agent
 * reports the outcome.
 */
import {
  evaluatePolicies,
  needsBondFacts,
  type BondFacts,
  type PaymentIntent,
  formatUsd,
  hostOf,
  microsToDecimal,
  PERIODS,
  rateLimitWindows,
  remainingBudget,
  requirementToMicros,
  safeParsePolicy,
  type AuthorizeResponse,
  type NamedPolicy,
} from '@aetherpay/core';
import { bondFactsFor, getUsage, Prisma, type PrismaClient } from '@aetherpay/db';
import type { z } from 'zod';
import type { authorizeRequestSchema, completeRequestSchema } from '@aetherpay/core';
import type { Logger } from '../logger.js';
import { checkSpendVaults } from './vaults.js';
import { enqueueEvent } from './webhooks.js';

type AuthorizeInput = z.output<typeof authorizeRequestSchema>;
type CompleteInput = z.output<typeof completeRequestSchema>;
type Tx = Prisma.TransactionClient;
/** A policy decision, widened for vault codes such as APPROVAL_REQUIRED. */
type Decision =
  { allowed: true } | { allowed: false; code: string; reason: string; policy?: string };

export interface LoadedPolicies {
  project: NamedPolicy[];
  agent: NamedPolicy[];
}

/** Loads enabled policies; rows that no longer validate are skipped and logged. */
export async function loadPolicies(
  db: Tx | PrismaClient,
  projectId: string,
  agentId: string,
  logger?: Logger,
): Promise<LoadedPolicies> {
  const rows = await db.policy.findMany({
    where: { projectId, enabled: true, OR: [{ agentId: null }, { agentId }] },
    orderBy: { createdAt: 'asc' },
  });
  const out: LoadedPolicies = { project: [], agent: [] };
  for (const row of rows) {
    const parsed = safeParsePolicy(row.rules);
    if (!parsed.success) {
      // Fail closed: an unreadable policy blocks payments rather than being ignored.
      logger?.error({ policyId: row.id }, 'stored policy failed validation');
      out[row.agentId ? 'agent' : 'project'].push({
        name: `${row.name} (invalid)`,
        rules: { version: 1, limits: { perRequest: '0' }, allow: {}, deny: {} },
      });
      continue;
    }
    out[row.agentId ? 'agent' : 'project'].push({
      name: row.agentId ? `agent policy "${row.name}"` : `project policy "${row.name}"`,
      rules: parsed.data,
    });
  }
  return out;
}

export interface AuthorizeDeps {
  prisma: PrismaClient;
  logger: Logger;
  ttlSeconds: number;
  now?: () => Date;
}

export async function authorizePayment(
  deps: AuthorizeDeps,
  projectId: string,
  agentId: string,
  input: AuthorizeInput,
): Promise<AuthorizeResponse> {
  const { prisma, logger } = deps;
  const now = deps.now?.() ?? new Date();
  const host = hostOf(input.url) ?? '';
  const amountMicros = requirementToMicros({
    network: input.network,
    asset: input.asset,
    amount: input.amount,
  });

  // Safe retries: same idempotency key → same answer, no second reservation.
  if (input.idempotencyKey) {
    const existing = await prisma.payment.findUnique({
      where: { projectId_idempotencyKey: { projectId, idempotencyKey: input.idempotencyKey } },
    });
    if (existing) return toAuthorizeResponse(existing);
  }

  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
        const agent = await tx.agent.findUnique({ where: { id: agentId } });
        if (!agent || agent.projectId !== projectId) {
          return { authorized: false, code: 'AGENT_NOT_FOUND', reason: 'Agent not found' } as const;
        }

        let decision: Decision;
        let approvalId: string | undefined;
        let useApprovalId: string | undefined;
        if (agent.status === 'PAUSED') {
          decision = {
            allowed: false,
            code: 'AGENT_PAUSED',
            reason: `Agent is paused${agent.pausedReason ? `: ${agent.pausedReason}` : ''}`,
            policy: 'agent',
          };
        } else {
          const policies = await loadPolicies(tx, projectId, agentId, logger);
          // Bond facts are looked up once, and only if a policy or sealed vault asks for them.
          let bondLookup: Promise<BondFacts | null> | undefined;
          const bondFacts = () => (bondLookup ??= bondFactsFor(tx, input.url, input.method, now));
          const intent: PaymentIntent = {
            url: input.url,
            network: input.network,
            asset: input.asset,
            payTo: input.payTo,
            amountMicros,
            at: now,
          };
          if (needsBondFacts([...policies.project, ...policies.agent])) {
            intent.bond = await bondFacts();
          }
          const windows = rateLimitWindows([...policies.project, ...policies.agent]);
          decision = { allowed: true };
          if (policies.project.length > 0) {
            const usage = await getUsage(tx, { projectId }, windows, now);
            decision = evaluatePolicies(policies.project, intent, usage);
          }
          if (decision.allowed && policies.agent.length > 0) {
            const usage = await getUsage(tx, { projectId, agentId }, windows, now);
            decision = evaluatePolicies(policies.agent, intent, usage);
          }
          // Sealed spend vaults: limits nobody can loosen until the seal ends.
          if (decision.allowed) {
            const v = await checkSpendVaults(tx, {
              projectId,
              agentId,
              intent,
              bondFacts,
              request: {
                url: input.url.slice(0, 2048),
                host,
                network: input.network,
                asset: input.asset,
                payTo: input.payTo,
                amount: input.amount,
                description: input.description ?? null,
              },
              amountMicros,
              now,
              logger,
            });
            if (v.deny) decision = { allowed: false, ...v.deny };
            approvalId = v.approvalId;
            useApprovalId = v.useApprovalId;
          }
        }

        const base = {
          projectId,
          agentId,
          direction: 'OUTBOUND' as const,
          url: input.url.slice(0, 2048),
          host,
          method: input.method.toUpperCase(),
          scheme: input.scheme,
          network: input.network,
          asset: input.asset,
          payTo: input.payTo,
          amount: input.amount,
          amountMicros: amountMicros ?? null,
          description: input.description ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
        };
        const eventData = {
          agentId,
          agentName: agent.name,
          url: base.url,
          network: base.network,
          asset: base.asset,
          payTo: base.payTo,
          amount: base.amount,
          amountUsd: amountMicros === undefined ? null : microsToDecimal(amountMicros),
        };

        if (!decision.allowed) {
          if (decision.policy) {
            decision = { ...decision, reason: `${decision.reason} [${decision.policy}]` };
          }
          const payment = await tx.payment.create({
            data: {
              ...base,
              status: 'DENIED',
              denyCode: decision.code,
              errorReason: decision.reason,
            },
          });
          await enqueueEvent(tx, projectId, 'payment.denied', {
            paymentId: payment.id,
            ...eventData,
            code: decision.code,
            reason: decision.reason,
          });
          logger.info({ projectId, agentId, code: decision.code }, 'payment denied');
          return {
            authorized: false,
            code: decision.code,
            reason: decision.reason,
            ...(approvalId ? { approvalId } : {}),
          } as const;
        }

        const expiresAt = new Date(now.getTime() + deps.ttlSeconds * 1000);
        const payment = await tx.payment.create({
          data: { ...base, status: 'AUTHORIZED', expiresAt },
        });
        if (useApprovalId) {
          await tx.paymentApproval.update({
            where: { id: useApprovalId },
            data: { status: 'USED', paymentId: payment.id },
          });
        }
        await enqueueEvent(tx, projectId, 'payment.authorized', {
          paymentId: payment.id,
          ...eventData,
        });
        return {
          authorized: true,
          authorizationId: payment.id,
          expiresAt: expiresAt.toISOString(),
          ...(amountMicros === undefined ? {} : { amountUsd: microsToDecimal(amountMicros) }),
        } as const;
      },
      { timeout: 10_000, maxWait: 5_000 },
    );
  } catch (err) {
    // Two retries with the same idempotency key raced: return the winner's answer.
    if (
      input.idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const existing = await prisma.payment.findUnique({
        where: { projectId_idempotencyKey: { projectId, idempotencyKey: input.idempotencyKey } },
      });
      if (existing) return toAuthorizeResponse(existing);
    }
    throw err;
  }
}

function toAuthorizeResponse(p: {
  id: string;
  status: string;
  expiresAt: Date | null;
  amountMicros: bigint | null;
  denyCode: string | null;
  errorReason: string | null;
}): AuthorizeResponse {
  if (p.status === 'DENIED') {
    return { authorized: false, code: p.denyCode ?? 'DENIED', reason: p.errorReason ?? 'Denied' };
  }
  if (p.status !== 'AUTHORIZED') {
    return {
      authorized: false,
      code: 'ALREADY_COMPLETED',
      reason: `This authorization was already reported as ${p.status.toLowerCase()}`,
    };
  }
  return {
    authorized: true,
    authorizationId: p.id,
    expiresAt: (p.expiresAt ?? new Date()).toISOString(),
    ...(p.amountMicros === null ? {} : { amountUsd: microsToDecimal(p.amountMicros) }),
  };
}

export class NotFoundError extends Error {}
export class ConflictError extends Error {}

const FINAL: Record<CompleteInput['status'], 'SETTLED' | 'FAILED' | 'CANCELED'> = {
  settled: 'SETTLED',
  failed: 'FAILED',
  canceled: 'CANCELED',
};

export async function completePayment(
  prisma: PrismaClient,
  projectId: string,
  agentId: string,
  paymentId: string,
  input: CompleteInput,
): Promise<{ id: string; status: string }> {
  const target = FINAL[input.status];
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status FROM "Payment"
      WHERE id = ${paymentId} AND "projectId" = ${projectId} AND "agentId" = ${agentId}
        AND direction = 'OUTBOUND'
      FOR UPDATE`;
    const row = rows[0];
    if (!row) throw new NotFoundError('Payment not found');
    if (row.status === target) return { id: row.id, status: row.status }; // idempotent
    if (row.status !== 'AUTHORIZED') {
      throw new ConflictError(`Payment is ${row.status.toLowerCase()}, not authorized`);
    }
    const p = await tx.payment.update({
      where: { id: paymentId },
      data: {
        status: target,
        transaction: input.transaction ?? null,
        payer: input.payer ?? null,
        errorReason: input.errorReason ?? null,
        httpStatus: input.httpStatus ?? null,
        latencyMs: input.latencyMs ?? null,
        settledAt: target === 'SETTLED' ? new Date() : null,
      },
      include: { agent: { select: { name: true } } },
    });
    if (target !== 'CANCELED') {
      await enqueueEvent(
        tx,
        projectId,
        target === 'SETTLED' ? 'payment.settled' : 'payment.failed',
        {
          paymentId: p.id,
          direction: 'outbound',
          agentId,
          agentName: p.agent?.name ?? null,
          url: p.url,
          network: p.network,
          asset: p.asset,
          payTo: p.payTo,
          payer: p.payer,
          amount: p.amount,
          amountUsd: p.amountMicros === null ? null : microsToDecimal(p.amountMicros),
          transaction: p.transaction,
          errorReason: p.errorReason,
        },
      );
    }
    return { id: p.id, status: p.status };
  });
}

/** Agent's view of its own budget: policies, spend per window, tightest remaining amount. */
export async function agentSummary(
  prisma: PrismaClient,
  projectId: string,
  agentId: string,
  logger: Logger,
) {
  const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId } });
  const policies = await loadPolicies(prisma, projectId, agentId, logger);
  const [projectUsage, agentUsage] = await Promise.all([
    getUsage(prisma, { projectId }),
    getUsage(prisma, { projectId, agentId }),
  ]);
  const spentUsd: Record<string, string> = {};
  for (const p of [...PERIODS, 'total'] as const) {
    spentUsd[p] = microsToDecimal(agentUsage.spentMicros[p] ?? 0n);
  }
  const remaining = [
    remainingBudget(policies.project, projectUsage),
    remainingBudget(policies.agent, agentUsage),
  ]
    .filter((r) => r !== undefined)
    .sort((a, b) => (a.micros < b.micros ? -1 : 1))[0];
  return {
    agent: {
      id: agent.id,
      name: agent.name,
      status: agent.status === 'PAUSED' ? 'paused' : 'active',
    },
    projectId,
    policies: [...policies.project, ...policies.agent],
    spentUsd,
    remainingUsd: remaining ? microsToDecimal(remaining.micros) : null,
    remainingDisplay: remaining
      ? `${formatUsd(remaining.micros, { symbol: true })} (${remaining.period})`
      : null,
  };
}
