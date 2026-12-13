'use server';

import {
  parseSpendVaultRules,
  spendLoosenings,
  validateSealSeconds,
  vaultPhase,
  type Loosening,
} from '@aetherpay/core';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { overLimit, projectPlan } from '@/lib/plan';
import { spendRulesFromForm } from '@/lib/vaults';
import { fail, str, type ActionState } from './state';

/** How long an approved payment stays usable (matches the API). */
const APPROVAL_USE_SECONDS = 3600;

function path(projectId: string) {
  return `/projects/${projectId}/vaults`;
}

function looseningText(items: Loosening[]): string {
  return `A sealed vault can only get stricter. These changes would loosen it: ${items
    .map((l) => `${l.field} (${l.from} → ${l.to})`)
    .join('; ')}`;
}

export async function createVault(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  let id: string;
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const name = str(form, 'name').slice(0, 80) || 'Vault';
    const agentId = str(form, 'agentId');
    const agent = await prisma.agent.findFirst({ where: { id: agentId, projectId } });
    if (!agent) return { error: 'Choose an agent' };
    const limit = overLimit(
      await projectPlan(projectId),
      'vaults',
      await prisma.vault.count({ where: { projectId } }),
    );
    if (limit) return { error: limit };

    const parsed = spendRulesFromForm(form);
    if (!parsed.ok) return { error: parsed.error };
    const vault = await prisma.vault.create({
      data: {
        projectId,
        agentId,
        name,
        kind: 'SPEND',
        rules: parsed.rules,
        events: {
          create: {
            actor: user.id,
            type: 'CREATED',
            data: { rules: parsed.rules },
          },
        },
      },
    });
    await audit(projectId, user.id, 'vault.created', vault.id, { kind: 'SPEND', agentId });
    id = vault.id;
  } catch (err) {
    return fail(err);
  }
  redirect(`${path(projectId)}/${id}`);
}

export async function updateVaultRules(
  projectId: string,
  vaultId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const vault = await prisma.vault.findFirst({ where: { id: vaultId, projectId } });
    if (!vault) return { error: 'Vault not found' };
    const phase = vaultPhase(vault, new Date());
    if (phase === 'ended') return { error: 'This session has ended; create a new vault instead.' };

    const parsed = spendRulesFromForm(form);
    if (!parsed.ok) return { error: parsed.error };
    if (phase === 'sealed') {
      const loose = spendLoosenings(parseSpendVaultRules(vault.rules), parsed.rules);
      if (loose.length > 0) return { error: looseningText(loose) };
    }
    const next: object = parsed.rules;

    // The row lock and the re-check stop two edits racing past the tighten-only rule.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Vault" WHERE id = ${vault.id} FOR UPDATE`;
      const fresh = await tx.vault.findUniqueOrThrow({ where: { id: vault.id } });
      if (JSON.stringify(fresh.rules) !== JSON.stringify(vault.rules)) {
        throw new Error('The rules changed meanwhile; reload and try again.');
      }
      await tx.vault.update({
        where: { id: vault.id },
        data: { rules: next },
      });
      await tx.vaultEvent.create({
        data: {
          vaultId: vault.id,
          actor: user.id,
          type: phase === 'sealed' ? 'TIGHTENED' : 'RULES_CHANGED',
          data: { before: vault.rules, after: next },
        },
      });
    });
    await audit(projectId, user.id, 'vault.rules_changed', vault.id, { phase });
    revalidatePath(path(projectId), 'layout');
    return { ok: phase === 'sealed' ? 'Tightened. The new rules apply now.' : 'Rules saved.' };
  } catch (err) {
    return fail(err);
  }
}

export async function sealVault(
  projectId: string,
  vaultId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    if (str(form, 'confirm') !== 'SEAL') return { error: 'Type SEAL to confirm' };
    const hours = Number(str(form, 'hours'));
    const seconds = Math.round(hours * 3600);
    const bad = validateSealSeconds(seconds);
    if (bad) return { error: bad };

    const now = new Date();
    const until = new Date(now.getTime() + seconds * 1000);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Vault" WHERE id = ${vaultId} AND "projectId" = ${projectId} FOR UPDATE`;
      const vault = await tx.vault.findFirst({ where: { id: vaultId, projectId } });
      if (!vault) throw new Error('Vault not found');
      if (vault.sealedAt) throw new Error('This vault is already sealed');
      const live = await tx.vault.count({
        where: { agentId: vault.agentId, sealedUntil: { gt: now } },
      });
      if (live > 0) throw new Error('This agent already has a sealed spend vault');
      await tx.vault.update({
        where: { id: vault.id },
        data: { sealedAt: now, sealedUntil: until },
      });
      await tx.vaultEvent.create({
        data: {
          vaultId: vault.id,
          actor: user.id,
          type: 'SEALED',
          data: { until: until.toISOString() },
        },
      });
    });
    await audit(projectId, user.id, 'vault.sealed', vaultId, { until: until.toISOString() });
    revalidatePath(path(projectId), 'layout');
    return { ok: `Sealed until ${until.toUTCString()}.` };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteDraftVault(projectId: string, vaultId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  const r = await prisma.vault.deleteMany({ where: { id: vaultId, projectId, sealedAt: null } });
  if (r.count > 0) await audit(projectId, user.id, 'vault.deleted', vaultId);
  revalidatePath(path(projectId), 'layout');
  redirect(path(projectId));
}

export async function decideApproval(
  projectId: string,
  approvalId: string,
  decision: 'approve' | 'reject',
): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  const now = new Date();
  const r = await prisma.paymentApproval.updateMany({
    where: { id: approvalId, projectId, status: 'PENDING', expiresAt: { gt: now } },
    data:
      decision === 'approve'
        ? {
            status: 'APPROVED',
            decidedBy: user.id,
            decidedAt: now,
            expiresAt: new Date(now.getTime() + APPROVAL_USE_SECONDS * 1000),
          }
        : { status: 'REJECTED', decidedBy: user.id, decidedAt: now },
  });
  if (r.count > 0) {
    await audit(
      projectId,
      user.id,
      `approval.${decision === 'approve' ? 'approved' : 'rejected'}`,
      approvalId,
    );
  }
  revalidatePath(`/projects/${projectId}`, 'layout');
}
