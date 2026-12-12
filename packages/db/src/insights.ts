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
  trading: {
    /** Per mode: filled buys and sells, realized P&L of sells, USD traded. */
    paper: ModeRecord;
    live: ModeRecord;
    /** Orders the sealed rules refused, and orders stopped by a halt. */
    refused: number;
    halted: number;
    /** Times a vault's loss limit halted buying. */
    lossHalts: number;
  };
  payments: { approved: number; approvedMicros: string; blocked: number };
  vaults: { sealed: number; active: number };
  lastActivityAt: string | null;
}

export interface ModeRecord {
  buys: number;
  sells: number;
  tradedMicros: string;
  realizedMicros: string;
  /** Sells that closed at a profit / at a loss. */
  wins: number;
  losses: number;
}

const emptyMode = (): ModeRecord => ({
  buys: 0,
  sells: 0,
  tradedMicros: '0',
  realizedMicros: '0',
  wins: 0,
  losses: 0,
});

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
  const [orders, payments, vaults, lossHalts, lastOrder, lastPayment] = await Promise.all([
    prisma.tradeOrder.groupBy({
      by: ['mode', 'side', 'result'],
      where: { vault: { agentId: agent.id } },
      _count: { _all: true },
      _sum: { micros: true, realizedMicros: true },
    }),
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
    prisma.vaultEvent.count({ where: { vault: { agentId: agent.id }, type: 'HALTED' } }),
    prisma.tradeOrder.findFirst({
      where: { vault: { agentId: agent.id } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    prisma.payment.findFirst({
      where: { agentId: agent.id },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ]);
  const wins = await prisma.tradeOrder.groupBy({
    by: ['mode'],
    where: {
      vault: { agentId: agent.id },
      side: 'sell',
      result: 'FILLED',
      realizedMicros: { gt: 0 },
    },
    _count: { _all: true },
  });
  const loses = await prisma.tradeOrder.groupBy({
    by: ['mode'],
    where: {
      vault: { agentId: agent.id },
      side: 'sell',
      result: 'FILLED',
      realizedMicros: { lt: 0 },
    },
    _count: { _all: true },
  });

  const modes = { PAPER: emptyMode(), LIVE: emptyMode() };
  const traded = { PAPER: 0n, LIVE: 0n };
  const realized = { PAPER: 0n, LIVE: 0n };
  let refused = 0;
  let halted = 0;
  for (const g of orders) {
    if (g.result === 'REFUSED') refused += g._count._all;
    if (g.result === 'HALTED') halted += g._count._all;
    if (g.result !== 'FILLED') continue;
    const m = modes[g.mode];
    if (g.side === 'buy') m.buys += g._count._all;
    else m.sells += g._count._all;
    traded[g.mode] += g._sum.micros ?? 0n;
    realized[g.mode] += g._sum.realizedMicros ?? 0n;
  }
  for (const mode of ['PAPER', 'LIVE'] as const) {
    modes[mode].tradedMicros = traded[mode].toString();
    modes[mode].realizedMicros = realized[mode].toString();
    modes[mode].wins = wins.find((w) => w.mode === mode)?._count._all ?? 0;
    modes[mode].losses = loses.find((w) => w.mode === mode)?._count._all ?? 0;
  }
  const approvedRows = payments.filter((p) => p.status === 'AUTHORIZED' || p.status === 'SETTLED');
  const now = new Date();
  const last = [lastOrder?.createdAt, lastPayment?.createdAt]
    .filter((d): d is Date => d instanceof Date)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const id = agent.erc8004 as TrackRecord['erc8004'];
  return {
    slug: agent.publicSlug,
    name: agent.name,
    description: agent.description,
    publicSince: agent.publicSince?.toISOString() ?? null,
    createdAt: agent.createdAt.toISOString(),
    erc8004: id && typeof id === 'object' && 'agentId' in id ? id : null,
    trading: { paper: modes.PAPER, live: modes.LIVE, refused, halted, lossHalts },
    payments: {
      approved: approvedRows.reduce((n, p) => n + p._count._all, 0),
      approvedMicros: approvedRows.reduce((n, p) => n + (p._sum.amountMicros ?? 0n), 0n).toString(),
      blocked: payments.find((p) => p.status === 'DENIED')?._count._all ?? 0,
    },
    vaults: {
      sealed: vaults.length,
      active: vaults.filter((v) => v.sealedUntil !== null && v.sealedUntil > now).length,
    },
    lastActivityAt: last?.toISOString() ?? null,
  };
}

/** Public agents, most LIVE realized P&L first, then paper. */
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
        cmp(BigInt(a.trading.live.realizedMicros), BigInt(b.trading.live.realizedMicros)) ||
        cmp(BigInt(a.trading.paper.realizedMicros), BigInt(b.trading.paper.realizedMicros)),
    )
    .slice(0, limit);
}

export interface PlatformStats {
  generatedAt: string;
  /** Agents with a payment or an order in the last 7 days. */
  weeklyActiveAgents: number;
  last30d: {
    /** Outbound payments the policies approved / blocked, and their USD value. */
    paymentsApproved: number;
    paymentsApprovedMicros: string;
    paymentsBlocked: number;
    paymentsBlockedMicros: string;
    /** Trade orders checked against sealed rules, and how many were refused or halted. */
    ordersChecked: number;
    ordersStopped: number;
    tradedMicros: string;
  };
  totals: { projects: number; agents: number; sealedVaults: number; publicAgents: number };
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
  const [
    payAgents,
    orderAgents,
    pay30,
    orders30,
    projects,
    agents,
    sealedVaults,
    publicAgents,
    cohort,
  ] = await Promise.all([
    prisma.payment.findMany({
      where: { createdAt: { gte: d7 }, agentId: { not: null }, direction: 'OUTBOUND' },
      distinct: ['agentId'],
      select: { agentId: true },
    }),
    prisma.vault.findMany({
      where: { orders: { some: { createdAt: { gte: d7 }, actor: 'agent' } } },
      distinct: ['agentId'],
      select: { agentId: true },
    }),
    prisma.payment.groupBy({
      by: ['status'],
      where: { createdAt: { gte: d30 }, direction: 'OUTBOUND' },
      _count: { _all: true },
      _sum: { amountMicros: true },
    }),
    prisma.tradeOrder.groupBy({
      by: ['result'],
      where: { createdAt: { gte: d30 } },
      _count: { _all: true },
      _sum: { micros: true },
    }),
    prisma.project.count(),
    prisma.agent.count(),
    prisma.vault.count({ where: { sealedAt: { not: null } } }),
    prisma.agent.count({ where: { publicSlug: { not: null } } }),
    prisma.project.findMany({
      where: { createdAt: { gte: d60, lt: d30 } },
      select: {
        id: true,
        payments: { where: { createdAt: { gte: d30 } }, select: { id: true }, take: 1 },
        vaults: {
          where: { orders: { some: { createdAt: { gte: d30 } } } },
          select: { id: true },
          take: 1,
        },
      },
    }),
  ]);
  const active = new Set([...payAgents, ...orderAgents].map((r) => r.agentId));
  const approved = pay30.filter((p) => p.status === 'AUTHORIZED' || p.status === 'SETTLED');
  const blocked = pay30.filter((p) => p.status === 'DENIED');
  const sum = (rows: { _sum: { amountMicros: bigint | null } }[]) =>
    rows.reduce((n, r) => n + (r._sum.amountMicros ?? 0n), 0n).toString();
  const count = (rows: { _count: { _all: number } }[]) =>
    rows.reduce((n, r) => n + r._count._all, 0);
  const retained = cohort.filter((p) => p.payments.length > 0 || p.vaults.length > 0).length;
  return {
    generatedAt: now.toISOString(),
    weeklyActiveAgents: active.size,
    last30d: {
      paymentsApproved: count(approved),
      paymentsApprovedMicros: sum(approved),
      paymentsBlocked: count(blocked),
      paymentsBlockedMicros: sum(blocked),
      ordersChecked: count(orders30),
      ordersStopped: count(orders30.filter((o) => o.result === 'REFUSED' || o.result === 'HALTED')),
      tradedMicros: orders30
        .filter((o) => o.result === 'FILLED')
        .reduce((n, o) => n + (o._sum.micros ?? 0n), 0n)
        .toString(),
    },
    totals: { projects, agents, sealedVaults, publicAgents },
    retention30d: cohort.length > 0 ? retained / cohort.length : null,
  };
}
