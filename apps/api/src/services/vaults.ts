/**
 * Vaults in the API: sealed spend vaults are an extra policy on every agent payment
 * (and may require a person's approval).
 */
import {
  evaluatePolicies,
  formatUsd,
  needsApproval,
  parseUsd,
  rateLimitWindows,
  spendVaultRulesSchema,
  vaultPhase,
  type BondFacts,
  type PaymentIntent,
} from '@aetherpay/core';
import { enqueueEvent, getUsage, type Prisma, type PrismaClient } from '@aetherpay/db';
import type { Logger } from '../logger.js';

type Tx = Prisma.TransactionClient;

/** How long a person has to decide, and how long an approval stays usable. */
export const APPROVAL_DECIDE_SECONDS = 24 * 3600;
export const APPROVAL_USE_SECONDS = 3600;

export interface SpendVaultCheck {
  deny?: { code: string; reason: string };
  /** With APPROVAL_REQUIRED: the pending request. */
  approvalId?: string;
  /** An approval this payment consumes once authorized. */
  useApprovalId?: string;
}

export interface SpendVaultArgs {
  projectId: string;
  agentId: string;
  intent: PaymentIntent;
  /** Looks up the bond covering the endpoint (memoized by the caller) for `requireBond`. */
  bondFacts: () => Promise<BondFacts | null>;
  /** Payment fields an approval is matched on (exact). */
  request: {
    url: string;
    host: string;
    network: string;
    asset: string;
    payTo: string;
    amount: string;
    description: string | null;
  };
  amountMicros: bigint | undefined;
  now: Date;
  logger: Logger;
}

/** Applies the agent's sealed spend vault(s) to a payment. Runs inside the payment lock. */
export async function checkSpendVaults(tx: Tx, a: SpendVaultArgs): Promise<SpendVaultCheck> {
  const vaults = await tx.vault.findMany({
    where: {
      projectId: a.projectId,
      agentId: a.agentId,
      kind: 'SPEND',
      sealedAt: { not: null },
      sealedUntil: { gt: a.now },
    },
    orderBy: { createdAt: 'asc' },
  });
  const out: SpendVaultCheck = {};
  for (const v of vaults) {
    const label = `vault "${v.name}"`;
    const parsed = spendVaultRulesSchema.safeParse(v.rules);
    if (!parsed.success) {
      // Fail closed: a sealed vault we cannot read blocks payments.
      a.logger.error({ vaultId: v.id }, 'stored vault rules failed validation');
      return { deny: { code: 'VAULT_INVALID', reason: `The ${label} has invalid rules` } };
    }
    const rules = parsed.data;
    const policy = { name: label, rules: rules.policy };
    const usage = await getUsage(
      tx,
      { projectId: a.projectId, agentId: a.agentId, ...(v.sealedAt ? { since: v.sealedAt } : {}) },
      rateLimitWindows([policy]),
      a.now,
    );
    const intent =
      rules.policy.requireBond && a.intent.bond === undefined
        ? { ...a.intent, bond: await a.bondFacts() }
        : a.intent;
    const d = evaluatePolicies([policy], intent, usage);
    if (!d.allowed) return { deny: { code: d.code, reason: `${d.reason} [${d.policy}]` } };

    if (needsApproval(rules, a.amountMicros)) {
      const match = {
        projectId: a.projectId,
        vaultId: v.id,
        agentId: a.agentId,
        url: a.request.url,
        network: a.request.network,
        asset: a.request.asset,
        payTo: a.request.payTo,
        amount: a.request.amount,
      };
      const approved = await tx.paymentApproval.findFirst({
        where: { ...match, status: 'APPROVED', paymentId: null, expiresAt: { gt: a.now } },
        orderBy: { decidedAt: 'asc' },
      });
      if (approved) {
        out.useApprovalId = approved.id;
        continue;
      }
      const existing = await tx.paymentApproval.findFirst({
        where: { ...match, status: 'PENDING', expiresAt: { gt: a.now } },
      });
      const pending =
        existing ??
        (await tx.paymentApproval.create({
          data: {
            ...match,
            host: a.request.host,
            amountMicros: a.amountMicros ?? null,
            description: a.request.description,
            expiresAt: new Date(a.now.getTime() + APPROVAL_DECIDE_SECONDS * 1000),
          },
        }));
      if (!existing) {
        await enqueueEvent(tx, a.projectId, 'approval.requested', {
          approvalId: pending.id,
          vaultId: v.id,
          vaultName: v.name,
          agentId: a.agentId,
          host: a.request.host,
          url: a.request.url,
          usd: a.amountMicros === undefined ? null : (Number(a.amountMicros) / 1e6).toFixed(2),
          expiresAt: pending.expiresAt.toISOString(),
        });
      }
      const above =
        rules.approvalAbove === undefined ? '' : formatUsd(parseUsd(rules.approvalAbove));
      return {
        deny: {
          code: 'APPROVAL_REQUIRED',
          reason: `Payments above ${above} need a person's approval in the dashboard; retry the same request once approved [${label}]`,
        },
        approvalId: pending.id,
      };
    }
  }
  return out;
}

/** The agent's vaults with their phase (newest first). */
export async function listAgentVaults(prisma: PrismaClient, agentId: string, now = new Date()) {
  const rows = await prisma.vault.findMany({
    where: { agentId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return rows.map((v) => ({
    id: v.id,
    name: v.name,
    kind: 'spend' as const,
    phase: vaultPhase(v, now),
    sealedAt: v.sealedAt?.toISOString() ?? null,
    sealedUntil: v.sealedUntil?.toISOString() ?? null,
    rules: v.rules,
  }));
}
