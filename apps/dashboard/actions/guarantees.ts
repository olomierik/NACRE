'use server';

import { guaranteeTermsSchema, parseUsd, type GuaranteeTermsInput } from '@aetherpay/core';
import {
  depositCalls,
  linkRegistration,
  maintenanceCall,
  normalizeEndpointUrl,
  openDispute,
  registerCall,
  type WalletCall,
} from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getAddress, isAddress, isHash, type Hex } from 'viem';
import { audit, requireProject } from '@/lib/access';
import { bondedChain } from '@/lib/bonded';
import { prisma } from '@/lib/db';
import { overLimit, projectPlan } from '@/lib/plan';
import { fail, str, type ActionState } from './state';

const NO_CHAIN =
  'The guarantee contracts are not configured on this dashboard (BONDED_* settings).';

function address(form: FormData, key: string, label: string): string {
  const v = str(form, key);
  if (!isAddress(v)) throw new Error(`${label} must be a 0x wallet address`);
  return getAddress(v);
}

/** "99.9" (percent) as basis points. */
function pctBps(form: FormData, key: string): number {
  const n = Number(str(form, key));
  if (!Number.isFinite(n)) throw new Error(`Enter a number for ${key}`);
  return Math.round(n * 100);
}

function httpsUrl(raw: string, label: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} must be a full https:// address`);
  }
  if (url.protocol !== 'https:') throw new Error(`${label} must use https`);
  return normalizeEndpointUrl(url.toString());
}

async function ownGuarantee(projectId: string, guaranteeId: string) {
  const g = await prisma.guarantee.findFirst({
    where: { id: guaranteeId, provider: { projectId } },
  });
  if (!g) throw new Error('Unknown guarantee');
  return g;
}

function refresh(projectId: string, guaranteeId?: string) {
  revalidatePath(`/projects/${projectId}/guarantees`);
  if (guaranteeId) revalidatePath(`/projects/${projectId}/guarantees/${guaranteeId}`);
}

// ---------------------------------------------------------------------------------- profile

export async function saveProvider(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const name = str(form, 'name');
    if (name.length < 2 || name.length > 80) return { error: 'Name: 2 to 80 characters' };
    const ownerAddress = address(form, 'ownerAddress', 'Bond owner');
    const contactEmail = str(form, 'contactEmail') || null;
    if (contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) {
      return { error: 'That is not an email address' };
    }
    const existing = await prisma.provider.findUnique({
      where: { projectId },
      include: { guarantees: { where: { onchainId: { not: null } }, select: { id: true } } },
    });
    if (existing && existing.ownerAddress !== ownerAddress && existing.guarantees.length > 0) {
      return {
        error:
          'The bond owner is fixed once a guarantee is registered on chain: the bond belongs to that wallet.',
      };
    }
    await prisma.provider.upsert({
      where: { projectId },
      create: { projectId, name, ownerAddress, contactEmail },
      update: { name, ownerAddress, contactEmail },
    });
    await audit(projectId, user.id, 'provider.saved', projectId, { ownerAddress });
    refresh(projectId);
    return { ok: 'Saved.' };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------------------- drafts

export async function createGuarantee(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  let id: string;
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const provider = await prisma.provider.findUnique({ where: { projectId } });
    if (!provider) return { error: 'Save your provider profile first' };
    const name = str(form, 'name');
    if (name.length < 2 || name.length > 80) return { error: 'Name: 2 to 80 characters' };
    const method = str(form, 'method').toUpperCase() || 'GET';
    if (!['GET', 'POST'].includes(method)) return { error: 'Method must be GET or POST' };
    const endpointUrl = httpsUrl(str(form, 'endpointUrl'), 'Endpoint');
    const healthRaw = str(form, 'healthUrl');
    const healthUrl = healthRaw
      ? httpsUrl(healthRaw, 'Health URL')
      : new URL('/bonded/health', endpointUrl).toString();
    const signerAddress = str(form, 'signerAddress')
      ? address(form, 'signerAddress', 'Receipt signer')
      : provider.ownerAddress;

    const input: GuaranteeTermsInput = {
      uptimeTargetBps: pctBps(form, 'uptimePct'),
      p95LatencyMs: Number(str(form, 'p95LatencyMs')),
      maxErrorRateBps: pctBps(form, 'maxErrorPct'),
      maxSchemaFailBps: pctBps(form, 'maxSchemaFailPct'),
      payoutMultiple: Number(str(form, 'payoutMultiple')),
      epochCapUsd: str(form, 'epochCapUsd'),
      minBondUsd: str(form, 'minBondUsd'),
      epochSeconds: Number(str(form, 'epochHours') || '1') * 3_600,
    };
    const parsed = guaranteeTermsSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues.map((i) => i.message).join('; ') };
    }
    const limit = overLimit(
      await projectPlan(projectId),
      'guarantees',
      await prisma.guarantee.count({ where: { providerId: provider.id } }),
    );
    if (limit) return { error: limit };
    const dup = await prisma.guarantee.findFirst({
      where: { providerId: provider.id, endpointUrl, method },
      select: { id: true },
    });
    if (dup) return { error: 'You already have a guarantee for that endpoint and method' };
    const g = await prisma.guarantee.create({
      data: {
        providerId: provider.id,
        name,
        endpointUrl,
        method,
        healthUrl,
        signerAddress,
        terms: parsed.data,
      },
    });
    id = g.id;
    await audit(projectId, user.id, 'guarantee.created', g.id, { endpointUrl });
  } catch (err) {
    return fail(err);
  }
  refresh(projectId);
  redirect(`/projects/${projectId}/guarantees/${id}`);
}

export async function deleteDraftGuarantee(projectId: string, guaranteeId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.guarantee.deleteMany({
    where: { id: guaranteeId, provider: { projectId }, onchainId: null },
  });
  await audit(projectId, user.id, 'guarantee.deleted', guaranteeId);
  refresh(projectId);
  redirect(`/projects/${projectId}/guarantees`);
}

/** After the wallet sent GuaranteeRegistry.register: checks the terms on chain and links. */
export async function linkGuarantee(
  projectId: string,
  guaranteeId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const chain = bondedChain();
    if (!chain) return { error: NO_CHAIN };
    const txHash = str(form, 'txHash');
    if (!isHash(txHash)) return { error: 'That is not a transaction hash' };
    await ownGuarantee(projectId, guaranteeId);
    const r = await linkRegistration(prisma, chain, guaranteeId, txHash);
    if ('error' in r) return { error: r.error };
    await audit(projectId, user.id, 'guarantee.registered', guaranteeId, {
      onchainId: r.onchainId.toString(),
      txHash,
    });
    refresh(projectId, guaranteeId);
    return { ok: `Registered as guarantee #${r.onchainId.toString()}. Now post the bond.` };
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------------------- wallet calls

export type WalletRequest =
  | { kind: 'register' }
  | { kind: 'deposit'; amountUsd: string }
  | { kind: 'maintenance'; startsAt: string; endsAt: string }
  | { kind: 'dispute'; epoch: number; reason: string; evidenceUrl?: string; evidence: string };

export interface WalletPlan {
  error?: string;
  chainId?: number;
  transactions?: WalletCall[];
  ok?: string;
}

/**
 * The transactions a provider's wallet sends for one step. The dashboard prepares them and
 * the user's own wallet signs; no key is held here.
 */
export async function walletCalls(
  projectId: string,
  guaranteeId: string,
  req: WalletRequest,
): Promise<WalletPlan> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const chain = bondedChain();
    if (!chain) return { error: NO_CHAIN };
    const d = chain.deployment;
    const g = await ownGuarantee(projectId, guaranteeId);
    switch (req.kind) {
      case 'register': {
        if (g.onchainId !== null) return { error: 'Already registered' };
        return { chainId: d.chainId, transactions: [registerCall(d, g)] };
      }
      case 'deposit': {
        if (g.onchainId === null) return { error: 'Register the guarantee first' };
        let micros: bigint;
        try {
          micros = parseUsd(req.amountUsd);
        } catch {
          return { error: 'Enter an amount in USDC, e.g. 500' };
        }
        if (micros <= 0n) return { error: 'Enter an amount above zero' };
        return { chainId: d.chainId, transactions: depositCalls(d, g.onchainId, micros) };
      }
      case 'maintenance': {
        const start = Date.parse(req.startsAt);
        const end = Date.parse(req.endsAt);
        if (Number.isNaN(start) || Number.isNaN(end)) return { error: 'Pick a start and an end' };
        const r = await maintenanceCall(prisma, d, g, {
          start: Math.floor(start / 1000) * 1000,
          end: Math.floor(end / 1000) * 1000,
        });
        if ('error' in r) return { error: r.error };
        return { chainId: d.chainId, transactions: [r.transaction] };
      }
      case 'dispute': {
        const reason = req.reason.trim();
        if (reason.length < 10) return { error: 'Explain the dispute in at least 10 characters' };
        if (!req.evidence.trim()) return { error: 'Paste the evidence (logs, maintenance proof)' };
        const r = await openDispute(prisma, d, g, {
          epoch: req.epoch,
          reason: reason.slice(0, 2000),
          raisedBy: projectId,
          evidenceUrl: req.evidenceUrl?.trim() || undefined,
          evidence: req.evidence.slice(0, 100_000),
        });
        if ('error' in r) return { error: r.error };
        await audit(projectId, user.id, 'dispute.opened', r.dispute.id, {
          guaranteeId,
          epoch: req.epoch,
          evidenceHash: r.dispute.evidenceHash satisfies Hex,
        });
        refresh(projectId, guaranteeId);
        return {
          chainId: d.chainId,
          transactions: r.transactions,
          ok: `Dispute recorded; the arbitrator decides by ${r.dispute.decideBy.slice(0, 16).replace('T', ' ')} UTC.`,
        };
      }
    }
  } catch (err) {
    return fail(err);
  }
}
