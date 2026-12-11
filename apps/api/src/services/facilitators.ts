/**
 * Per-project Smart Facilitator Routers for hosted mode, plus the shared observation log
 * that seeds every router with network-wide success rates and latencies.
 */
import type { FacilitatorObservation } from '@aetherpay/core';
import { decryptSecret, type Prisma, type PrismaClient } from '@aetherpay/db';
import {
  SmartFacilitatorRouter,
  type FacilitatorEndpoint,
  type RoutingStrategy,
} from '@aetherpay/router';
import { coreLogger, type Logger } from '../logger.js';

export interface FacilitatorRegistryOptions {
  prisma: PrismaClient;
  encryptionKey: Buffer;
  logger: Logger;
  /** Used for projects that configured no facilitator of their own. */
  defaults: FacilitatorEndpoint[];
  /** Router cache lifetime; config changes apply after this (default 60 s). */
  ttlMs?: number;
}

interface CacheEntry {
  router: SmartFacilitatorRouter;
  expires: number;
}

export interface FacilitatorStatRow {
  facilitatorId: string;
  samples: number;
  successRate: number;
  latencyMs: number;
}

export class FacilitatorRegistry {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly pending: Array<Prisma.FacilitatorObservationCreateManyInput> = [];
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: FacilitatorRegistryOptions) {}

  async forProject(projectId: string): Promise<SmartFacilitatorRouter> {
    const hit = this.cache.get(projectId);
    if (hit && hit.expires > Date.now()) return hit.router;

    const project = await this.opts.prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      include: { facilitators: { where: { enabled: true }, orderBy: { priority: 'asc' } } },
    });
    const endpoints: FacilitatorEndpoint[] =
      project.facilitators.length > 0
        ? project.facilitators.map((f) => {
            const auth = f.authEncrypted
              ? decryptSecret(f.authEncrypted, this.opts.encryptionKey)
              : undefined;
            return {
              id: f.slug,
              name: f.name,
              url: f.url,
              priority: f.priority,
              ...(auth ? { headers: { Authorization: auth } } : {}),
              fee: {
                ...(f.feeFlatUsd ? { flatUsd: f.feeFlatUsd } : {}),
                ...(f.feeBps !== null ? { bps: f.feeBps } : {}),
              },
            };
          })
        : this.opts.defaults;
    if (endpoints.length === 0) throw new Error('No facilitators configured');

    const router = new SmartFacilitatorRouter({
      facilitators: endpoints,
      strategy: project.routingStrategy as RoutingStrategy,
      logger: coreLogger(this.opts.logger),
      onObservation: (obs) => {
        this.observe(projectId, obs);
      },
    });
    for (const s of await this.stats(endpoints.map((e) => e.id))) {
      router.seedStats(s.facilitatorId, s);
    }
    this.cache.set(projectId, { router, expires: Date.now() + (this.opts.ttlMs ?? 60_000) });
    return router;
  }

  invalidate(projectId: string): void {
    this.cache.delete(projectId);
  }

  /** Queues an observation; written in batches. */
  observe(projectId: string | null, obs: FacilitatorObservation): void {
    if (this.pending.length >= 10_000) return; // shed load rather than grow without bound
    this.pending.push({
      projectId,
      facilitatorId: obs.facilitatorId,
      operation: obs.operation,
      network: obs.network ?? null,
      ok: obs.ok,
      latencyMs: obs.latencyMs,
      occurredAt: new Date(obs.occurredAt),
    });
    this.flushTimer ??= setTimeout(() => void this.flush(), 2000);
    this.flushTimer.unref();
  }

  async flush(): Promise<void> {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const batch = this.pending.splice(0, this.pending.length);
    if (batch.length === 0) return;
    try {
      await this.opts.prisma.facilitatorObservation.createMany({ data: batch });
    } catch (err) {
      this.opts.logger.error(
        { err, count: batch.length },
        'failed to store facilitator observations',
      );
    }
  }

  /** Network-wide stats over the last hour (verify/settle only). */
  async stats(facilitatorIds?: string[], windowMs = 3_600_000): Promise<FacilitatorStatRow[]> {
    const since = new Date(Date.now() - windowMs);
    const rows = await this.opts.prisma.facilitatorObservation.groupBy({
      by: ['facilitatorId'],
      where: {
        occurredAt: { gte: since },
        operation: { in: ['verify', 'settle'] },
        ...(facilitatorIds ? { facilitatorId: { in: facilitatorIds } } : {}),
      },
      _count: { _all: true },
      _avg: { latencyMs: true },
    });
    const ok = await this.opts.prisma.facilitatorObservation.groupBy({
      by: ['facilitatorId'],
      where: {
        occurredAt: { gte: since },
        operation: { in: ['verify', 'settle'] },
        ok: true,
        ...(facilitatorIds ? { facilitatorId: { in: facilitatorIds } } : {}),
      },
      _count: { _all: true },
    });
    const okBy = new Map(ok.map((r) => [r.facilitatorId, r._count._all]));
    return rows.map((r) => ({
      facilitatorId: r.facilitatorId,
      samples: r._count._all,
      successRate: r._count._all === 0 ? 1 : (okBy.get(r.facilitatorId) ?? 0) / r._count._all,
      latencyMs: Math.round(r._avg.latencyMs ?? 0),
    }));
  }
}
