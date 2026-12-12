/**
 * Directory of real pay-per-call (x402) services an AetherPay agent can pay, read from each
 * provider's own manifest (`/.well-known/x402`). Two sources:
 *
 * - curated providers we have read the docs of (DIRECTORY_SOURCES), and
 * - seller listings from the dashboard (ServiceListing rows), re-checked every refresh: a
 *   listing whose manifest stops answering or stops parsing is marked BROKEN and hidden.
 *
 * Only USDC payment options on networks AetherPay agents pay on are kept (see
 * normalizeX402Manifest in @aetherpay/core). Fetched with a timeout, cached for an hour; a
 * failed refresh keeps serving the last good copy.
 */
import { BRAND, normalizeX402Manifest, type X402Endpoint } from '@aetherpay/core';
import type { Prisma, PrismaClient } from '@aetherpay/db';

export type DirectoryEndpoint = X402Endpoint;

export interface DirectorySource {
  id: string;
  manifest: string;
  docs: string;
  /** What we could verify about the provider, for people. */
  note: string;
}

export const DIRECTORY_SOURCES: readonly DirectorySource[] = [
  {
    // https://docs.offrouter.org ("Pay per call"); manifest read 2026-12-12: x402Version 2,
    // "exact" scheme, USDC on Base (eip155:8453) among its networks.
    id: 'offrouter',
    manifest: 'https://offrouter.org/.well-known/x402',
    docs: 'https://docs.offrouter.org',
    note: 'OpenAI-compatible model gateway (models run in GPU enclaves) plus web search and page fetch. Chat amounts are a per-request ceiling; the unused part is refunded on the network you paid on. Some OffRouter products are marked beta.',
  },
];

export interface DirectoryService {
  id: string;
  name: string;
  description: string | null;
  homepage: string | null;
  docs: string;
  note: string;
  live: boolean;
  /** "curated": checked against the provider's docs by us; "listed": added by its seller. */
  source: 'curated' | 'listed';
  endpoints: DirectoryEndpoint[];
  refreshedAt: string;
}

const LISTED_NOTE = `Listed by its seller. ${BRAND} checks the manifest every hour, not the service itself: your agent policies decide what it may pay.`;

export function normalizeManifest(
  source: DirectorySource,
  raw: unknown,
  now: Date,
): DirectoryService | null {
  const m = normalizeX402Manifest(source.manifest, raw);
  if (!m) return null;
  return {
    id: source.id,
    name: m.name,
    description: m.description,
    homepage: m.homepage,
    docs: source.docs,
    note: source.note,
    live: m.live,
    source: 'curated',
    endpoints: m.endpoints,
    refreshedAt: now.toISOString(),
  };
}

async function fetchManifest(f: typeof fetch, url: string): Promise<unknown> {
  const res = await f(url, {
    signal: AbortSignal.timeout(8_000),
    headers: { accept: 'application/json' },
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  const text = await res.text();
  if (text.length > 512_000) throw new Error('Manifest larger than 500 KB');
  return JSON.parse(text) as unknown;
}

export class ServiceDirectory {
  private cache = new Map<string, DirectoryService>();
  private fetchedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly opts: {
      sources?: readonly DirectorySource[];
      prisma?: PrismaClient;
      ttlMs?: number;
      fetchImpl?: typeof fetch;
    } = {},
  ) {}

  async list(): Promise<DirectoryService[]> {
    const stale = Date.now() - this.fetchedAt > (this.opts.ttlMs ?? 3_600_000);
    if (stale) {
      this.inflight ??= this.refresh().finally(() => {
        this.inflight = null;
      });
      // Cold: wait for the first read. Stale: serve the last copy, refresh in the background.
      if (this.cache.size === 0) await this.inflight;
    }
    return [...this.cache.values()];
  }

  private async refresh(): Promise<void> {
    const f = this.opts.fetchImpl ?? fetch;
    const now = new Date();
    await Promise.all(
      (this.opts.sources ?? DIRECTORY_SOURCES).map(async (s) => {
        try {
          const svc = normalizeManifest(s, await fetchManifest(f, s.manifest), now);
          if (svc) this.cache.set(s.id, svc);
        } catch {
          // Keep the last good copy.
        }
      }),
    );
    await this.refreshListings(f, now);
    this.fetchedAt = Date.now();
  }

  private async refreshListings(f: typeof fetch, now: Date): Promise<void> {
    const prisma = this.opts.prisma;
    if (!prisma) return;
    let rows: { id: string; manifestUrl: string }[];
    try {
      rows = await prisma.serviceListing.findMany({
        where: { status: { not: 'REJECTED' } },
        select: { id: true, manifestUrl: true },
        take: 500,
      });
    } catch {
      return;
    }
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith('listing:')) this.cache.delete(key);
    }
    await Promise.all(
      rows.map(async (r) => {
        let error: string | null = null;
        let m: ReturnType<typeof normalizeX402Manifest> = null;
        try {
          m = normalizeX402Manifest(r.manifestUrl, await fetchManifest(f, r.manifestUrl));
          if (!m) error = 'Not a valid x402 manifest';
          else if (m.endpoints.length === 0) {
            error = 'No endpoint takes USDC on a supported network';
          }
        } catch (e) {
          error = e instanceof Error ? e.message.slice(0, 200) : 'Unreachable';
        }
        const good = error === null ? m : null;
        await prisma.serviceListing
          .update({
            where: { id: r.id },
            data: {
              status: good ? 'LIVE' : 'BROKEN',
              lastCheckedAt: now,
              lastError: error,
              ...(good
                ? {
                    name: good.name,
                    endpoints: good.endpoints as unknown as Prisma.InputJsonValue,
                  }
                : {}),
            },
          })
          .catch(() => undefined);
        if (!good) return;
        this.cache.set(`listing:${r.id}`, {
          id: `listing:${r.id}`,
          name: good.name,
          description: good.description,
          homepage: good.homepage,
          docs: good.homepage ?? new URL(r.manifestUrl).origin,
          note: LISTED_NOTE,
          live: good.live,
          source: 'listed',
          endpoints: good.endpoints,
          refreshedAt: now.toISOString(),
        });
      }),
    );
  }
}
