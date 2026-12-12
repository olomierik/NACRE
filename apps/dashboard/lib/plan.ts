import 'server-only';
import { activePlan, PLAN_LIMITS, type PlanId, type PlanLimits } from '@aetherpay/core';
import { prisma } from '@/lib/db';

export interface ProjectPlan {
  plan: PlanId;
  until: Date | null;
  limits: PlanLimits;
}

export async function projectPlan(projectId: string): Promise<ProjectPlan> {
  const p = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { plan: true, planUntil: true },
  });
  const plan = activePlan(p);
  return { plan, until: plan === 'PRO' ? p.planUntil : null, limits: PLAN_LIMITS[plan] };
}

/** An error message when `count` already reaches the plan's limit, else null. */
export function overLimit(plan: ProjectPlan, what: keyof PlanLimits, count: number): string | null {
  const max = plan.limits[what];
  if (typeof max !== 'number' || count < max) return null;
  const label: Record<string, string> = {
    agents: 'agents',
    vaults: 'vaults',
    alertChannels: 'alert channels',
    listings: 'marketplace listings',
  };
  return plan.plan === 'PRO'
    ? `Your plan allows ${String(max)} ${label[what] ?? what}.`
    : `The Free plan allows ${String(max)} ${label[what] ?? what}. Upgrade to Pro on the Plan page.`;
}

/** The USDC address Pro is paid to (public). Unset: payments are not open yet. */
export function treasuryAddress(): `0x${string}` | null {
  const a = process.env.NEXT_PUBLIC_AETHERPAY_TREASURY ?? '';
  return /^0x[0-9a-fA-F]{40}$/.test(a) ? (a as `0x${string}`) : null;
}

/** AetherPay swap fee on agent swaps in vault contracts deployed from the desk (0.10%). */
export const VAULT_FEE_BPS = 10;
