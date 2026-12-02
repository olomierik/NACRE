import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { providerLabel } from './provider-label.js';

export interface UsageDeps {
  db: Db;
  guards: AuthGuards;
}

/** Buckets are UTC hours (24h) or UTC days (7d, 30d). */
export const RANGES = {
  '24h': { stepS: 3600, buckets: 24 },
  '7d': { stepS: 86_400, buckets: 7 },
  '30d': { stepS: 86_400, buckets: 30 },
} as const;
export type UsageRange = keyof typeof RANGES;

/** Start of the window: the bucket containing `now`, minus (buckets - 1) steps. */
export function windowStart(range: UsageRange, now: number): Date {
  const { stepS, buckets } = RANGES[range];
  const step = stepS * 1000;
  return new Date(Math.floor(now / step) * step - (buckets - 1) * step);
}

const PLAYGROUND = 'playground';
const PAGE = 50;

interface SeriesRow {
  t: Date;
  requests: number;
  errors: number;
  spend: bigint;
  input_tokens: bigint;
  output_tokens: bigint;
}
interface LatencyRow {
  p50: number | null;
  p95: number | null;
  ttft_p50: number | null;
}

const str = (v: bigint | null | undefined) => (v ?? 0n).toString();
const round = (v: number | null) => (v === null ? null : Math.round(v));

/**
 * Usage analytics and the request log for the account's dashboard. Metadata only: prompts
 * and responses are never stored. Customers see what they were charged, never our costs.
 */
export function usageRoutes(app: FastifyInstance, deps: UsageDeps): void {
  const preHandler = [deps.guards.requireUser, deps.guards.requireMfa];
  const accountIdOf = async (req: FastifyRequest) =>
    (await ensureUserAndAccount(deps.db, authOf(req))).account.id;

  async function names(accountId: string) {
    const [keys, providers] = await Promise.all([
      deps.db.apiKey.findMany({
        where: { accountId },
        select: { id: true, name: true, prefix: true, revokedAt: true },
      }),
      deps.db.provider.findMany({ select: { id: true, kind: true, slug: true, name: true } }),
    ]);
    return {
      key: (id: string | null) => {
        if (id === null)
          return { id: PLAYGROUND, name: 'Playground', prefix: null, revoked: false };
        const k = keys.find((x) => x.id === id);
        return {
          id,
          name: k?.name ?? 'Deleted key',
          prefix: k?.prefix ?? null,
          revoked: Boolean(k?.revokedAt),
        };
      },
      provider: (id: string | null) => {
        const p = id ? providers.find((x) => x.id === id) : undefined;
        return p ? providerLabel(p) : null;
      },
    };
  }

  app.get('/api/usage', { preHandler }, async (req) => {
    const { range } = z
      .object({ range: z.enum(['24h', '7d', '30d']).default('7d') })
      .parse(req.query);
    const accountId = await accountIdOf(req);
    const { stepS, buckets } = RANGES[range];
    const from = windowStart(range, Date.now());
    const where: Prisma.UsageEventWhereInput = { accountId, createdAt: { gte: from } };
    const sum = {
      priceMicros: true,
      inputTokens: true,
      outputTokens: true,
    } as const;

    const [series, latency, byModel, byKey, byProvider, n] = await Promise.all([
      deps.db.$queryRaw<SeriesRow[]>`
        SELECT date_bin(make_interval(secs => ${stepS}::int), created_at, TIMESTAMPTZ '1970-01-01 00:00:00+00') AS t,
               count(*)::int AS requests,
               (count(*) FILTER (WHERE status <> 'success'))::int AS errors,
               coalesce(sum(price_micros), 0)::bigint AS spend,
               coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
               coalesce(sum(output_tokens), 0)::bigint AS output_tokens
        FROM usage_events
        WHERE account_id = ${accountId}::uuid AND created_at >= ${from}
        GROUP BY 1 ORDER BY 1`,
      deps.db.$queryRaw<LatencyRow[]>`
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE status = 'success') AS p50,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE status = 'success') AS p95,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE status = 'success' AND stream) AS ttft_p50
        FROM usage_events
        WHERE account_id = ${accountId}::uuid AND created_at >= ${from}`,
      deps.db.usageEvent.groupBy({
        by: ['modelSlug'],
        where,
        _count: { _all: true },
        _sum: sum,
      }),
      deps.db.usageEvent.groupBy({ by: ['apiKeyId'], where, _count: { _all: true }, _sum: sum }),
      deps.db.usageEvent.groupBy({
        by: ['providerId', 'credentialSource'],
        where,
        _count: { _all: true },
        _sum: sum,
      }),
      names(accountId),
    ]);

    // Fill empty buckets so charts have a point for every hour/day.
    const byT = new Map(series.map((r) => [r.t.getTime(), r]));
    const points = Array.from({ length: buckets }, (_, i) => {
      const t = from.getTime() + i * stepS * 1000;
      const r = byT.get(t);
      return {
        t: new Date(t).toISOString(),
        requests: r?.requests ?? 0,
        errors: r?.errors ?? 0,
        spendMicros: str(r?.spend),
        inputTokens: Number(r?.input_tokens ?? 0n),
        outputTokens: Number(r?.output_tokens ?? 0n),
      };
    });

    type Group = {
      _count: { _all: number };
      _sum: { priceMicros: bigint | null; inputTokens: number | null; outputTokens: number | null };
    };
    const metrics = (g: Group) => ({
      requests: g._count._all,
      spendMicros: str(g._sum.priceMicros),
      inputTokens: g._sum.inputTokens ?? 0,
      outputTokens: g._sum.outputTokens ?? 0,
    });
    const bySpend = <T extends Group>(a: T, b: T) => {
      const d = (b._sum.priceMicros ?? 0n) - (a._sum.priceMicros ?? 0n);
      return d !== 0n ? (d > 0n ? 1 : -1) : b._count._all - a._count._all;
    };

    const totals = points.reduce(
      (acc, p) => ({
        requests: acc.requests + p.requests,
        errors: acc.errors + p.errors,
        spend: acc.spend + BigInt(p.spendMicros),
        inputTokens: acc.inputTokens + p.inputTokens,
        outputTokens: acc.outputTokens + p.outputTokens,
      }),
      { requests: 0, errors: 0, spend: 0n, inputTokens: 0, outputTokens: 0 },
    );
    const lat = latency[0];

    return {
      data: {
        range,
        bucketSeconds: stepS,
        totals: {
          requests: totals.requests,
          errors: totals.errors,
          spendMicros: totals.spend.toString(),
          inputTokens: totals.inputTokens,
          outputTokens: totals.outputTokens,
          latencyP50Ms: round(lat?.p50 ?? null),
          latencyP95Ms: round(lat?.p95 ?? null),
          ttftP50Ms: round(lat?.ttft_p50 ?? null),
        },
        series: points,
        byModel: byModel.sort(bySpend).map((g) => ({ model: g.modelSlug, ...metrics(g) })),
        byKey: byKey.sort(bySpend).map((g) => ({ key: n.key(g.apiKeyId), ...metrics(g) })),
        byProvider: byProvider.sort(bySpend).map((g) => ({
          provider: n.provider(g.providerId),
          credential: g.credentialSource,
          ...metrics(g),
        })),
      },
    };
  });

  app.get('/api/usage/requests', { preHandler }, async (req) => {
    const q = z
      .object({
        cursor: z.uuid().optional(),
        status: z.enum(['success', 'error', 'client_closed']).optional(),
        model: z.string().min(1).max(200).optional(),
        key: z.union([z.uuid(), z.literal(PLAYGROUND)]).optional(),
      })
      .parse(req.query);
    const accountId = await accountIdOf(req);
    const rows = await deps.db.usageEvent.findMany({
      where: {
        accountId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.model ? { modelSlug: q.model } : {}),
        ...(q.key ? { apiKeyId: q.key === PLAYGROUND ? null : q.key } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const n = await names(accountId);
    const page = rows.slice(0, PAGE);
    return {
      data: page.map((r) => ({
        id: r.id,
        requestId: r.requestId,
        createdAt: r.createdAt,
        model: r.modelSlug,
        provider: n.provider(r.providerId),
        credential: r.credentialSource,
        key: n.key(r.apiKeyId),
        status: r.status,
        errorCode: r.errorCode,
        stream: r.stream,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cachedTokens: r.cachedTokens,
        usageEstimated: r.usageEstimated,
        // What the customer was charged; never our upstream cost or margin.
        priceMicros: r.priceMicros.toString(),
        latencyMs: r.latencyMs,
        ttftMs: r.ttftMs,
      })),
      nextCursor: rows.length > PAGE ? (page.at(-1)?.id ?? null) : null,
    };
  });
}
