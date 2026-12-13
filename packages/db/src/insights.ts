/**
 * Read-only figures built from the append-only records: an agent's public track record and
 * platform-wide usage metrics. Money stays in integer micro-USD (bigint) until display.
 */
import type { PrismaClient } from './generated/prisma/client.js';

export interface TrackRecord {
  slug: string;
  name: string;
  description: string | null;
  publicSince: string | null;
  createdAt: string;
  erc8004: { chainId: number; agentId: string; registry: string; txHash: string } | null;
  payments: { approved: number; approvedMicros: string; blocked: number };
  /** Payouts this agent's wallet received from broken guarantees. */
  payouts: { count: number; micros: string };
  vaults: { sealed: number; active: number };
  lastActivityAt: string | null;
}

/** A URL-safe public slug from an agent's name, e.g. "Momentum Bot!" -> "momentum-bot". */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'agent'
  );
}

export async function trackRecord(prisma: PrismaClient, slug: string): Promise<TrackRecord | null> {
  const agent = await prisma.agent.findUnique({
    where: { publicSlug: slug },
    select: {
      id: true,
      name: true,
      description: true,
      publicSince: true,
      createdAt: true,
      erc8004: true,
      publicSlug: true,
    },
  });
  if (!agent?.publicSlug) return null;
  return buildRecord(prisma, { ...agent, publicSlug: agent.publicSlug });
}

async function buildRecord(
  prisma: PrismaClient,
  agent: {
    id: string;
    name: string;
    description: string | null;
    publicSince: Date | null;
    createdAt: Date;
    erc8004: unknown;
    publicSlug: string;
  },
): Promise<TrackRecord> {
  const [payments, vaults, lastPayment, wallet] = await Promise.all([
    prisma.payment.groupBy({
      by: ['status'],
      where: { agentId: agent.id, direction: 'OUTBOUND' },
      _count: { _all: true },
      _sum: { amountMicros: true },
    }),
    prisma.vault.findMany({
      where: { agentId: agent.id, sealedAt: { not: null } },
      select: { sealedUntil: true },
    }),
    prisma.payment.findFirst({
      where: { agentId: agent.id },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    prisma.agent.findUnique({ where: { id: agent.id }, select: { walletAddress: true } }),
  ]);
  const paid = wallet?.walletAddress
    ? await prisma.payout.aggregate({
        where: { buyerAddress: wallet.walletAddress.toLowerCase(), claimedTx: { not: null } },
        _count: { _all: true },
        _sum: { amountMicros: true },
      })
    : null;
  const approvedRows = payments.filter((p) => p.status === 'AUTHORIZED' || p.status === 'SETTLED');
  const now = new Date();
  const last = lastPayment?.createdAt;
  const id = agent.erc8004 as TrackRecord['erc8004'];
  return {
    slug: agent.publicSlug,
    name: agent.name,
    description: agent.description,
    publicSince: agent.publicSince?.toISOString() ?? null,
    createdAt: agent.createdAt.toISOString(),
    erc8004: id && typeof id === 'object' && 'agentId' in id ? id : null,
    payments: {
      approved: approvedRows.reduce((n, p) => n + p._count._all, 0),
      approvedMicros: approvedRows.reduce((n, p) => n + (p._sum.amountMicros ?? 0n), 0n).toString(),
      blocked: payments.find((p) => p.status === 'DENIED')?._count._all ?? 0,
    },
    payouts: {
      count: paid?._count._all ?? 0,
      micros: (paid?._sum.amountMicros ?? 0n).toString(),
    },
    vaults: {
      sealed: vaults.length,
      active: vaults.filter((v) => v.sealedUntil !== null && v.sealedUntil > now).length,
    },
    lastActivityAt: last?.toISOString() ?? null,
  };
}

/** Public agents, most USD paid inside their limits first. */
export async function leaderboard(prisma: PrismaClient, limit = 50): Promise<TrackRecord[]> {
  const agents = await prisma.agent.findMany({
    where: { publicSlug: { not: null } },
    select: {
      id: true,
      name: true,
      description: true,
      publicSince: true,
      createdAt: true,
      erc8004: true,
      publicSlug: true,
    },
    orderBy: { publicSince: 'asc' },
    take: 200,
  });
  const records = await Promise.all(
    agents.map((a) => buildRecord(prisma, { ...a, publicSlug: a.publicSlug ?? a.id })),
  );
  const cmp = (x: bigint, y: bigint) => (x === y ? 0 : y > x ? 1 : -1);
  return records
    .sort(
      (a, b) =>
        cmp(BigInt(a.payments.approvedMicros), BigInt(b.payments.approvedMicros)) ||
        b.payments.approved - a.payments.approved,
    )
    .slice(0, limit);
}

export interface PlatformStats {
  generatedAt: string;
  /** Agents with a payment in the last 7 days. */
  weeklyActiveAgents: number;
  last30d: {
    /** Outbound payments the policies approved / blocked, and their USD value. */
    paymentsApproved: number;
    paymentsApprovedMicros: string;
    paymentsBlocked: number;
    paymentsBlockedMicros: string;
    /** Guarantee epochs settled, how many broke a promise, and what buyers were paid. */
    epochsSettled: number;
    epochsBreached: number;
    payoutsMicros: string;
  };
  totals: {
    projects: number;
    agents: number;
    sealedVaults: number;
    publicAgents: number;
    /** Guarantees bonded at or above their floor, and the USDC they hold. */
    bondedGuarantees: number;
    bondedMicros: string;
  };
  /** Of projects created 30–60 days ago, the share with activity in the last 30 days (0–1). */
  retention30d: number | null;
}

export async function platformStats(
  prisma: PrismaClient,
  now = new Date(),
): Promise<PlatformStats> {
  const d7 = new Date(now.getTime() - 7 * 86_400_000);
  const d30 = new Date(now.getTime() - 30 * 86_400_000);
  const d60 = new Date(now.getTime() - 60 * 86_400_000);
  const [payAgents, pay30, epochs30, projects, agents, sealedVaults, publicAgents, bonded, cohort] =
    await Promise.all([
      prisma.payment.findMany({
        where: { createdAt: { gte: d7 }, agentId: { not: null }, direction: 'OUTBOUND' },
        distinct: ['agentId'],
        select: { agentId: true },
      }),
      prisma.payment.groupBy({
        by: ['status'],
        where: { createdAt: { gte: d30 }, direction: 'OUTBOUND' },
        _count: { _all: true },
        _sum: { amountMicros: true },
      }),
      prisma.epochResult.groupBy({
        by: ['breached'],
        where: { createdAt: { gte: d30 }, state: { in: ['FINALIZED', 'CHALLENGE', 'DISPUTED'] } },
        _count: { _all: true },
        _sum: { totalPayoutMicros: true },
      }),
      prisma.project.count(),
      prisma.agent.count(),
      prisma.vault.count({ where: { sealedAt: { not: null } } }),
      prisma.agent.count({ where: { publicSlug: { not: null } } }),
      prisma.guarantee.aggregate({
        where: { status: 'ACTIVE' },
        _count: { _all: true },
        _sum: { bondMicros: true },
      }),
      prisma.project.findMany({
        where: { createdAt: { gte: d60, lt: d30 } },
        select: {
          id: true,
          payments: { where: { createdAt: { gte: d30 } }, select: { id: true }, take: 1 },
        },
      }),
    ]);
  const active = new Set(payAgents.map((r) => r.agentId));
  const approved = pay30.filter((p) => p.status === 'AUTHORIZED' || p.status === 'SETTLED');
  const blocked = pay30.filter((p) => p.status === 'DENIED');
  const sum = (rows: { _sum: { amountMicros: bigint | null } }[]) =>
    rows.reduce((n, r) => n + (r._sum.amountMicros ?? 0n), 0n).toString();
  const count = (rows: { _count: { _all: number } }[]) =>
    rows.reduce((n, r) => n + r._count._all, 0);
  const retained = cohort.filter((p) => p.payments.length > 0).length;
  return {
    generatedAt: now.toISOString(),
    weeklyActiveAgents: active.size,
    last30d: {
      paymentsApproved: count(approved),
      paymentsApprovedMicros: sum(approved),
      paymentsBlocked: count(blocked),
      paymentsBlockedMicros: sum(blocked),
      epochsSettled: count(epochs30),
      epochsBreached: count(epochs30.filter((e) => e.breached)),
      payoutsMicros: epochs30.reduce((n, e) => n + (e._sum.totalPayoutMicros ?? 0n), 0n).toString(),
    },
    totals: {
      projects,
      agents,
      sealedVaults,
      publicAgents,
      bondedGuarantees: bonded._count._all,
      bondedMicros: (bonded._sum.bondMicros ?? 0n).toString(),
    },
    retention30d: cohort.length > 0 ? retained / cohort.length : null,
  };
}
