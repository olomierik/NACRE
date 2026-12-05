import type { Db } from '../../lib/db.js';

const DAY_MS = 86_400_000;
export const EARNINGS_DAYS = 30;

interface DailyRow {
  day: Date;
  earned: bigint;
}

interface EndpointRow {
  provider_id: string;
  requests: number;
  errors: number;
  input_tokens: bigint;
  output_tokens: bigint;
  earned: bigint;
}

/**
 * A miner's earnings. Money comes from the ledger (`miner_earning` rows, the source of
 * truth for payouts); traffic per endpoint comes from usage events. The two agree by
 * construction: each earning row carries the cost of exactly one usage event (tested).
 */
export async function minerEarnings(db: Db, minerId: string, now = Date.now()) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const from = new Date(today - (EARNINGS_DAYS - 1) * DAY_MS);
  const endpointIds = (
    await db.provider.findMany({ where: { minerId, kind: 'miner' }, select: { id: true } })
  ).map((p) => p.id);

  const [allTime, recent, daily, perEndpoint] = await Promise.all([
    db.ledgerEntry.aggregate({
      where: { minerId, type: 'miner_earning' },
      _sum: { amountMicros: true },
    }),
    db.ledgerEntry.aggregate({
      where: { minerId, type: 'miner_earning', createdAt: { gte: from } },
      _sum: { amountMicros: true },
    }),
    db.$queryRaw<DailyRow[]>`
      SELECT date_trunc('day', created_at AT TIME ZONE 'UTC') AS day,
             coalesce(sum(amount_micros), 0)::bigint AS earned
      FROM ledger_entries
      WHERE miner_id = ${minerId}::uuid AND type = 'miner_earning' AND created_at >= ${from}
      GROUP BY 1 ORDER BY 1`,
    endpointIds.length === 0
      ? Promise.resolve([] as EndpointRow[])
      : db.$queryRaw<EndpointRow[]>`
      SELECT provider_id::text AS provider_id,
             count(*)::int AS requests,
             (count(*) FILTER (WHERE status <> 'success'))::int AS errors,
             coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
             coalesce(sum(output_tokens), 0)::bigint AS output_tokens,
             coalesce(sum(cost_micros), 0)::bigint AS earned
      FROM usage_events
      WHERE provider_id = ANY(${endpointIds}::uuid[]) AND created_at >= ${from}
      GROUP BY 1`,
  ]);

  // date_trunc on a UTC timestamp (without zone) comes back as midnight UTC.
  const byDay = new Map(daily.map((r) => [new Date(r.day).toISOString().slice(0, 10), r.earned]));
  const days = Array.from({ length: EARNINGS_DAYS }, (_, i) => {
    const date = new Date(from.getTime() + i * DAY_MS).toISOString().slice(0, 10);
    return { date, earnedMicros: (byDay.get(date) ?? 0n).toString() };
  });
  const sum = (f: (r: EndpointRow) => number | bigint) =>
    perEndpoint.reduce((n, r) => n + BigInt(f(r)), 0n).toString();

  return {
    allTimeMicros: (allTime._sum.amountMicros ?? 0n).toString(),
    last30d: {
      earnedMicros: (recent._sum.amountMicros ?? 0n).toString(),
      requests: Number(sum((r) => r.requests)),
      errors: Number(sum((r) => r.errors)),
      inputTokens: sum((r) => r.input_tokens),
      outputTokens: sum((r) => r.output_tokens),
    },
    daily: days,
    endpoints: perEndpoint.map((r) => ({
      id: r.provider_id,
      requests: r.requests,
      errors: r.errors,
      inputTokens: r.input_tokens.toString(),
      outputTokens: r.output_tokens.toString(),
      earnedMicros: r.earned.toString(),
    })),
  };
}
