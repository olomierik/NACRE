import { microsToUsd } from '@nacre/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../lib/db.js';

/**
 * Public GPU marketplace (M18): live listings with the owner's price, the hardware the
 * agent reported, trust and recent traffic. Never shows endpoint URLs, keys, agent
 * tokens, owner names or ids: developers reach listings only through the normal API.
 */
export interface MarketplaceDeps {
  db: Db;
  /** Cache lifetime for the public list (default 30 s). */
  ttlMs?: number;
  /** Listing fee on (M19): only paid listings are live. */
  requirePaid?: boolean;
}

const gpus = z
  .array(z.object({ name: z.string(), memoryMiB: z.number() }).loose())
  .catch([])
  .transform((list) => list.map((g) => ({ name: g.name, memoryMiB: g.memoryMiB })));

export interface MarketListing {
  id: string;
  model: { slug: string; displayName: string };
  priceIn: string;
  priceOut: string;
  listPriceIn: string;
  listPriceOut: string;
  /** Null when the GPU is reached by URL rather than the agent (hardware not reported). */
  gpus: Array<{ name: string; memoryMiB: number }> | null;
  trustScore: number;
  requests30d: number;
  listedAt: Date;
}

export async function liveListings(
  db: Db,
  now = new Date(),
  requirePaid = false,
): Promise<MarketListing[]> {
  const rows = await db.listing.findMany({
    where: {
      status: 'listed',
      ...(requirePaid ? { paidThrough: { gt: now } } : {}),
      miner: { status: 'active' },
      provider: { status: 'active', onboardedAt: { not: null } },
    },
    include: { provider: { include: { routes: { include: { model: true } } } } },
    orderBy: { createdAt: 'asc' },
  });
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const counts = rows.length
    ? await db.usageEvent.groupBy({
        by: ['providerId'],
        where: {
          providerId: { in: rows.map((r) => r.providerId) },
          status: 'success',
          createdAt: { gte: since },
        },
        _count: { _all: true },
      })
    : [];
  const served = new Map(counts.map((c) => [c.providerId, c._count._all]));
  return rows.flatMap((r) => {
    const route = r.provider.routes[0];
    if (!route?.model.active) return [];
    const info = (r.provider.agentInfo ?? {}) as Record<string, unknown>;
    return [
      {
        id: r.id,
        model: { slug: route.model.slug, displayName: route.model.displayName },
        priceIn: microsToUsd(r.priceInMicrosPer1M),
        priceOut: microsToUsd(r.priceOutMicrosPer1M),
        listPriceIn: microsToUsd(route.model.inputPriceMicrosPer1M),
        listPriceOut: microsToUsd(route.model.outputPriceMicrosPer1M),
        gpus: r.provider.connection === 'agent' ? gpus.parse(info.gpus) : null,
        trustScore: Math.round(r.provider.trustScore * 100) / 100,
        requests30d: served.get(r.providerId) ?? 0,
        listedAt: r.createdAt,
      },
    ];
  });
}

export function marketplaceRoutes(app: FastifyInstance, deps: MarketplaceDeps): void {
  const ttl = deps.ttlMs ?? 30_000;
  let cached: { at: number; data: Promise<MarketListing[]> } | null = null;

  app.get('/api/marketplace', async () => {
    const now = Date.now();
    if (!cached || now - cached.at > ttl) {
      const data = liveListings(deps.db, new Date(), deps.requirePaid ?? false);
      cached = { at: now, data };
      data.catch(() => {
        cached = null;
      });
    }
    return { data: await cached.data };
  });
}
