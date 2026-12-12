'use server';

import {
  parseSpendVaultRules,
  parseTradeVaultRules,
  parseUsd,
  spendLoosenings,
  tradeLoosenings,
  validateSealSeconds,
  vaultPhase,
  type Loosening,
} from '@aetherpay/core';
import {
  confirmLiveOrder,
  LIVE_STOCK_SYMBOLS,
  placeOrder,
  setTradeMode,
  setVaultContract,
} from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { visitorCountry } from '@/lib/geo';
import { overLimit, projectPlan } from '@/lib/plan';
import { liveChain, prices, spendRulesFromForm, tradeRulesFromForm } from '@/lib/vaults';
import { fail, str, type ActionState } from './state';

/** How long an approved payment stays usable (matches the API). */
const APPROVAL_USE_SECONDS = 3600;

/** Whether the rules allow stock tokens (no symbol list means every market, stocks included). */
function tradesStocks(rules: { symbols?: string[] | undefined }): boolean {
  return (
    rules.symbols === undefined ||
    rules.symbols.some((s) => (LIVE_STOCK_SYMBOLS as readonly string[]).includes(s))
  );
}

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
    const kind = str(form, 'kind') === 'trade' ? 'TRADE' : 'SPEND';
    const agent = await prisma.agent.findFirst({ where: { id: agentId, projectId } });
    if (!agent) return { error: 'Choose an agent' };
    const limit = overLimit(
      await projectPlan(projectId),
      'vaults',
      await prisma.vault.count({ where: { projectId } }),
    );
    if (limit) return { error: limit };

    const parsed = kind === 'SPEND' ? spendRulesFromForm(form) : tradeRulesFromForm(form);
    if (!parsed.ok) return { error: parsed.error };
    let startingCashMicros = 0n;
    if (kind === 'TRADE') {
      const cash = str(form, 'startingCash').replace(/[$,\s]/g, '');
      try {
        startingCashMicros = parseUsd(cash);
      } catch {
        return { error: 'Paper balance: a USD amount such as 1000' };
      }
      if (startingCashMicros <= 0n || startingCashMicros > 10_000_000_000_000n) {
        return { error: 'Paper balance must be between $0.01 and $10,000,000' };
      }
    }
    const vault = await prisma.vault.create({
      data: {
        projectId,
        agentId,
        name,
        kind,
        rules: parsed.rules,
        startingCashMicros,
        events: {
          create: {
            actor: user.id,
            type: 'CREATED',
            data: { rules: parsed.rules },
          },
        },
      },
    });
    await audit(projectId, user.id, 'vault.created', vault.id, { kind, agentId });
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

    let next: object;
    if (vault.kind === 'SPEND') {
      const parsed = spendRulesFromForm(form);
      if (!parsed.ok) return { error: parsed.error };
      if (phase === 'sealed') {
        const loose = spendLoosenings(parseSpendVaultRules(vault.rules), parsed.rules);
        if (loose.length > 0) return { error: looseningText(loose) };
      }
      next = parsed.rules;
    } else {
      const parsed = tradeRulesFromForm(form);
      if (!parsed.ok) return { error: parsed.error };
      if (phase === 'sealed') {
        const loose = tradeLoosenings(parseTradeVaultRules(vault.rules), parsed.rules);
        if (loose.length > 0) return { error: looseningText(loose) };
      }
      if (
        vault.mode === 'LIVE' &&
        tradesStocks(parsed.rules) &&
        !tradesStocks(parseTradeVaultRules(vault.rules))
      ) {
        return {
          error:
            'This vault is LIVE without stock markets. Switch it to PAPER, add the stocks, then switch back to LIVE to confirm you may trade stock tokens.',
        };
      }
      next = parsed.rules;
    }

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
      if (vault.kind === 'SPEND') {
        const live = await tx.vault.count({
          where: { agentId: vault.agentId, kind: 'SPEND', sealedUntil: { gt: now } },
        });
        if (live > 0) throw new Error('This agent already has a sealed spend vault');
      }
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

/** The owner's exit: sell a whole position, whatever the rules or halt say. */
export async function ownerSell(
  projectId: string,
  vaultId: string,
  symbol: string,
  _prev: ActionState,
  _form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const r = await placeOrder(prisma, prices(), {
      vaultId,
      projectId,
      actor: 'owner',
      userId: user.id,
      side: 'sell',
      symbol,
      all: true,
      live: liveChain(),
    });
    revalidatePath(`${path(projectId)}/${vaultId}`);
    if (r.status === 'awaiting_signature') {
      return { ok: 'Swap built: sign it below with the vault wallet to sell on chain.' };
    }
    if (r.status !== 'filled') return { error: r.reason ?? 'Not filled' };
    return { ok: `Sold ${r.fill?.shares ?? ''} ${symbol} for $${r.fill?.usd ?? ''}` };
  } catch (err) {
    return fail(err);
  }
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

/** Switch a trade vault between PAPER and LIVE. */
export async function setVaultMode(
  projectId: string,
  vaultId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const mode = str(form, 'mode') === 'LIVE' ? 'LIVE' : 'PAPER';
    if (mode === 'LIVE' && str(form, 'confirm').toUpperCase() !== 'LIVE') {
      return { error: 'Type LIVE to confirm that orders will move real funds' };
    }
    let budgetMicros: bigint | undefined;
    if (mode === 'LIVE') {
      try {
        budgetMicros = parseUsd(str(form, 'budget').replace(/[$,\s]/g, ''));
      } catch {
        return { error: 'Budget: a USD amount such as 500' };
      }
      const plan = await projectPlan(projectId);
      const cap = plan.limits.liveBudgetMicros;
      if (cap !== null && budgetMicros > cap) {
        return {
          error: `The Free plan allows LIVE budgets up to $${(Number(cap) / 1e6).toFixed(0)} per vault. Upgrade to Pro on the Plan page for more.`,
        };
      }
      // Robinhood stock tokens are not offered to US persons.
      const vault = await prisma.vault.findFirst({
        where: { id: vaultId, projectId },
        select: { rules: true },
      });
      if (vault && tradesStocks(parseTradeVaultRules(vault.rules))) {
        const country = await visitorCountry();
        if (country === 'US') {
          return {
            error:
              'Stock tokens are not available to US persons, so LIVE stock trading is off from the US. Remove the stock markets from this vault to trade coins LIVE.',
          };
        }
        if (str(form, 'notUs') !== 'on') {
          return { error: 'Confirm that you are not a US person to trade stock tokens LIVE.' };
        }
        await audit(projectId, user.id, 'vault.not_us_person', vaultId, { country });
      }
    }
    await setTradeMode(prisma, liveChain(), {
      vaultId,
      projectId,
      userId: user.id,
      mode,
      wallet: str(form, 'wallet'),
      ...(budgetMicros === undefined ? {} : { budgetMicros }),
    });
    await audit(projectId, user.id, mode === 'LIVE' ? 'vault.live' : 'vault.paper', vaultId);
    revalidatePath(`${path(projectId)}/${vaultId}`);
    return { ok: mode === 'LIVE' ? 'LIVE trading is on.' : 'Back to paper trading.' };
  } catch (err) {
    return fail(err);
  }
}

/** The owner signed a LIVE swap in the browser: record its fill from the chain. */
export async function confirmOwnerSwap(
  projectId: string,
  vaultId: string,
  orderId: string,
  txHash: string,
): Promise<{ ok?: string; error?: string }> {
  try {
    await requireProject(projectId, 'ADMIN');
    const r = await confirmLiveOrder(prisma, prices(), liveChain(), {
      vaultId,
      projectId,
      orderId,
      txHash,
    });
    revalidatePath(`${path(projectId)}/${vaultId}`);
    return r.status === 'filled'
      ? { ok: 'Swap confirmed on chain and recorded.' }
      : { error: r.reason ?? 'Not filled' };
  } catch (err) {
    return { error: fail(err).error ?? 'Could not confirm' };
  }
}

/** The owner deployed (or removed) the vault's on-chain contract on a chain: check and save it. */
export async function saveVaultContract(
  projectId: string,
  vaultId: string,
  chainId: number,
  txHash: string | null,
): Promise<{ ok?: string; error?: string }> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const r = await setVaultContract(prisma, liveChain(), {
      vaultId,
      projectId,
      userId: user.id,
      chainId,
      txHash,
    });
    await audit(
      projectId,
      user.id,
      r.address ? 'vault.contract' : 'vault.contract_removed',
      vaultId,
    );
    revalidatePath(`${path(projectId)}/${vaultId}`);
    return {
      ok: r.address
        ? `Vault contract ${r.address} verified and linked. LIVE orders on this chain now go through it.`
        : 'Vault contract unlinked.',
    };
  } catch (err) {
    return { error: fail(err).error ?? 'Could not save the contract' };
  }
}
