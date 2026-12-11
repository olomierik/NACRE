import 'server-only';
import { getUsage } from '@aetherpay/db';
import { prisma } from '@/lib/db';

export interface DayVolume {
  day: string; // YYYY-MM-DD (UTC)
  outMicros: bigint;
  inMicros: bigint;
}

/** Settled volume per UTC day, both directions, with empty days filled in. */
export async function dailyVolume(projectId: string, days = 30): Promise<DayVolume[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.$queryRaw<Array<{ day: Date; direction: string; total: string }>>`
    SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, direction,
           COALESCE(SUM("amountMicros"), 0)::text AS total
    FROM "Payment"
    WHERE "projectId" = ${projectId} AND status = 'SETTLED' AND "createdAt" >= ${since}
    GROUP BY 1, 2`;
  const byDay = new Map<string, DayVolume>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    byDay.set(d, { day: d, outMicros: 0n, inMicros: 0n });
  }
  for (const r of rows) {
    const key = new Date(r.day).toISOString().slice(0, 10);
    const entry = byDay.get(key);
    if (!entry) continue;
    if (r.direction === 'OUTBOUND') entry.outMicros = BigInt(r.total);
    else entry.inMicros = BigInt(r.total);
  }
  return [...byDay.values()];
}

export interface Totals {
  spentMicros: bigint;
  earnedMicros: bigint;
  settled: number;
  denied: number;
  failed: number;
  activeAgents: number;
}

export async function totals(projectId: string, days = 30): Promise<Totals> {
  const since = new Date(Date.now() - days * 86_400_000);
  const [sums, counts, activeAgents] = await Promise.all([
    prisma.payment.groupBy({
      by: ['direction'],
      where: { projectId, status: 'SETTLED', createdAt: { gte: since } },
      _sum: { amountMicros: true },
    }),
    prisma.payment.groupBy({
      by: ['status'],
      where: { projectId, createdAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.agent.count({ where: { projectId, status: 'ACTIVE' } }),
  ]);
  const sum = (d: string) => sums.find((s) => s.direction === d)?._sum.amountMicros ?? 0n;
  const count = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
  return {
    spentMicros: sum('OUTBOUND'),
    earnedMicros: sum('INBOUND'),
    settled: count('SETTLED'),
    denied: count('DENIED'),
    failed: count('FAILED'),
    activeAgents,
  };
}

export async function topHosts(projectId: string, days = 30, limit = 6) {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.payment.groupBy({
    by: ['host'],
    where: { projectId, direction: 'OUTBOUND', status: 'SETTLED', createdAt: { gte: since } },
    _sum: { amountMicros: true },
    _count: { _all: true },
    orderBy: { _sum: { amountMicros: 'desc' } },
    take: limit,
  });
  return rows.map((r) => ({
    label: r.host,
    micros: r._sum.amountMicros ?? 0n,
    count: r._count._all,
  }));
}

export async function denyReasons(projectId: string, days = 30, limit = 6) {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.payment.groupBy({
    by: ['denyCode'],
    where: { projectId, status: 'DENIED', createdAt: { gte: since } },
    _count: { _all: true },
    orderBy: { _count: { denyCode: 'desc' } },
    take: limit,
  });
  return rows.map((r) => ({ label: r.denyCode ?? 'UNKNOWN', count: r._count._all }));
}

export const PAYMENT_SELECT = {
  id: true,
  direction: true,
  status: true,
  url: true,
  host: true,
  network: true,
  amount: true,
  amountMicros: true,
  payTo: true,
  payer: true,
  transaction: true,
  denyCode: true,
  errorReason: true,
  facilitatorId: true,
  createdAt: true,
  agent: { select: { id: true, name: true } },
} as const;

export function agentUsage(projectId: string, agentId: string) {
  return getUsage(prisma, { projectId, agentId });
}

/** Network-wide facilitator health over the last hour (verify + settle). */
export async function facilitatorStats() {
  const since = new Date(Date.now() - 3_600_000);
  const rows = await prisma.$queryRaw<
    Array<{
      facilitatorId: string;
      samples: number;
      ok: number;
      avg: number | null;
      p95: number | null;
    }>
  >`
    SELECT "facilitatorId", COUNT(*)::int AS samples, COUNT(*) FILTER (WHERE ok)::int AS ok,
           AVG("latencyMs")::float AS avg,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs")::float AS p95
    FROM "FacilitatorObservation"
    WHERE "occurredAt" >= ${since} AND operation IN ('verify', 'settle')
    GROUP BY 1 ORDER BY samples DESC`;
  return rows.map((r) => ({
    facilitatorId: r.facilitatorId,
    samples: r.samples,
    successRate: r.samples ? r.ok / r.samples : 1,
    avgMs: Math.round(r.avg ?? 0),
    p95Ms: Math.round(r.p95 ?? 0),
  }));
}
