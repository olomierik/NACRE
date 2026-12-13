/**
 * Public, read-only routes: platform metrics, the agent leaderboard and profiles (with their
 * ERC-8004 registration files), and a status check. No account data beyond what an agent's
 * owner chose to make public.
 */
import { erc8004Registration, type Erc8004Identity } from '@aetherpay/core';
import { leaderboard, platformStats, trackRecord, type PrismaClient } from '@aetherpay/db';
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

export interface PublicRouteDeps {
  prisma: PrismaClient;
  /** Public base URLs, for links inside registration files. */
  apiUrl?: string;
  dashboardUrl?: string;
  /** Chain checks for /v1/public/status: chain id -> RPC URLs to try. */
  rpcUrls?: (chainId: number) => readonly string[];
  fetchImpl?: typeof fetch;
}

/** Tiny in-memory cache, so public pages never hammer the database. */
function cached<T>(ttlMs: number, load: () => Promise<T>): () => Promise<T> {
  let value: { at: number; v: T } | null = null;
  let inflight: Promise<T> | null = null;
  return async () => {
    if (value && Date.now() - value.at < ttlMs) return value.v;
    inflight ??= load()
      .then((v) => {
        value = { at: Date.now(), v };
        return v;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
}

const SLUG = /^[a-z0-9-]{1,40}$/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono env works here
export function registerPublicRoutes(app: Hono<any>, deps: PublicRouteDeps): void {
  const { prisma } = deps;
  const apiUrl = (deps.apiUrl ?? 'https://api.privex.world').replace(/\/+$/, '');
  const dashUrl = (deps.dashboardUrl ?? 'https://privex.world').replace(/\/+$/, '');
  const stats = cached(300_000, () => platformStats(prisma));
  const board = cached(120_000, () => leaderboard(prisma));

  app.get('/v1/public/stats', async (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(await stats());
  });

  app.get('/v1/public/agents', async (c) => {
    c.header('Cache-Control', 'public, max-age=120');
    return c.json({ agents: await board() });
  });

  app.get('/v1/public/agents/:slug', async (c) => {
    const slug = c.req.param('slug');
    if (!SLUG.test(slug)) throw new HTTPException(404, { message: 'No such public agent' });
    const r = await trackRecord(prisma, slug);
    if (!r) throw new HTTPException(404, { message: 'No such public agent' });
    c.header('Cache-Control', 'public, max-age=60');
    return c.json(r);
  });

  // The agent's ERC-8004 registration file (its agentURI).
  app.get('/v1/public/agents/:slug/erc8004.json', async (c) => {
    const slug = c.req.param('slug');
    if (!SLUG.test(slug)) throw new HTTPException(404, { message: 'No such public agent' });
    const a = await prisma.agent.findUnique({
      where: { publicSlug: slug },
      select: { name: true, description: true, erc8004: true },
    });
    if (!a) throw new HTTPException(404, { message: 'No such public agent' });
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(
      erc8004Registration({
        name: a.name,
        description: a.description,
        profileUrl: `${dashUrl}/agents/${slug}`,
        mcpUrl: `${apiUrl}/mcp`,
        image: `${dashUrl}/icon.svg`,
        identity: (a.erc8004 as Erc8004Identity | null) ?? null,
      }),
    );
  });

  // What is up right now: database, webhooks, monitors, and each chain's RPC.
  app.get('/v1/public/status', async (c) => {
    const f = deps.fetchImpl ?? fetch;
    const timed = async <T>(fn: () => Promise<T>) => {
      const t = performance.now();
      try {
        const v = await fn();
        return { ok: true, ms: Math.round(performance.now() - t), v };
      } catch {
        return { ok: false, ms: Math.round(performance.now() - t), v: null };
      }
    };
    const chains: Record<number, string> = {
      8453: 'Base',
      84532: 'Base Sepolia',
    };
    const [db, queue, lastProbe, ...rpcs] = await Promise.all([
      timed(() => prisma.$queryRaw`SELECT 1`),
      timed(() =>
        prisma.webhookDelivery.count({
          where: { status: 'PENDING', nextAttemptAt: { lt: new Date(Date.now() - 300_000) } },
        }),
      ),
      timed(async () => {
        const [monitors, probe] = await Promise.all([
          prisma.monitor.count({ where: { active: true } }),
          prisma.probe.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
        ]);
        return { monitors, at: probe?.createdAt ?? null };
      }),
      ...Object.keys(chains).map((id) =>
        timed(async () => {
          const url = deps.rpcUrls?.(Number(id))[0];
          if (!url) throw new Error('no rpc');
          const res = await f(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
            signal: AbortSignal.timeout(5_000),
          });
          const j = (await res.json()) as { result?: string };
          if (!j.result) throw new Error('no block');
          return Number(BigInt(j.result));
        }),
      ),
    ]);
    const probeAge = lastProbe.v?.at
      ? Math.round((Date.now() - lastProbe.v.at.getTime()) / 1000)
      : null;
    const monitors = lastProbe.v?.monitors ?? 0;
    const checks = [
      { name: 'API', ok: true, detail: 'Answering' },
      { name: 'Database', ok: db.ok, detail: db.ok ? `${String(db.ms)} ms` : 'Not answering' },
      {
        name: 'Alerts and webhooks',
        ok: queue.ok && (queue.v ?? 0) < 50,
        detail: queue.ok ? `${String(queue.v ?? 0)} deliveries overdue` : 'Unknown',
      },
      {
        name: 'Monitors',
        // With no monitor registered yet there is nothing to be late.
        ok: lastProbe.ok && (monitors === 0 || (probeAge !== null && probeAge < 300)),
        detail:
          monitors === 0
            ? 'No monitors registered'
            : probeAge === null
              ? `${String(monitors)} active, no probe yet`
              : `${String(monitors)} active, last probe ${String(probeAge)} s ago`,
      },
      ...Object.values(chains).map((name, i) => {
        const r = rpcs[i];
        return {
          name: `${name} RPC`,
          ok: r?.ok ?? false,
          detail: r?.ok ? `Block ${String(r.v)}, ${String(r.ms)} ms` : 'Not answering',
        };
      }),
    ];
    c.header('Cache-Control', 'public, max-age=30');
    return c.json({ ok: checks.every((x) => x.ok), checkedAt: new Date().toISOString(), checks });
  });
}
