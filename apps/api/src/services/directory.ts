/**
 * A small directory of real pay-per-call (x402) services an AetherPay agent can pay, read from
 * each provider's own machine-readable manifest (`/.well-known/x402`, x402 v2). Only payment
 * options on networks AetherPay agents can pay (see @aetherpay/core chains) are listed, so
 * every entry is something an agent can actually call through its policies.
 *
 * Sources are curated (a URL here is a provider we have read the docs of); entries are fetched
 * with a timeout, cached for an hour, and a failed refresh keeps serving the last good copy.
 */
import { getChain } from '@aetherpay/core';
import { z } from 'zod';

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

const acceptSchema = z.object({
  scheme: z.string(),
  network: z.string(),
  asset: z.string(),
  amount: z.string().regex(/^\d+$/),
  payTo: z.string(),
});
const manifestSchema = z.object({
  x402Version: z.number().optional(),
  name: z.string().max(100),
  description: z.string().max(1000).optional(),
  homepage: z.string().optional(),
  mode: z.string().optional(),
  endpoints: z
    .array(
      z.object({
        path: z.string().max(200),
        method: z.string().max(10),
        type: z.string().max(100).optional(),
        pricing_model: z.string().max(50).optional(),
        amount_semantics: z.string().max(50).optional(),
        accepts: z.array(acceptSchema).max(20).default([]),
      }),
    )
    .max(100),
});

export interface DirectoryEndpoint {
  url: string;
  method: string;
  type: string | null;
  pricing: string | null;
  /** Payment options AetherPay agents can pay, cheapest first. */
  prices: { network: string; networkName: string; usd: string; amount: string; asset: string }[];
}

export interface DirectoryService {
  id: string;
  name: string;
  description: string | null;
  homepage: string | null;
  docs: string;
  note: string;
  live: boolean;
  endpoints: DirectoryEndpoint[];
  refreshedAt: string;
}

function usd(amount: string): string {
  const n = BigInt(amount);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function normalizeManifest(
  source: DirectorySource,
  raw: unknown,
  now: Date,
): DirectoryService | null {
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  const origin = new URL(source.manifest).origin;
  const endpoints: DirectoryEndpoint[] = [];
  for (const e of m.endpoints) {
    if (!e.path.startsWith('/')) continue;
    const prices = e.accepts
      .filter((a) => {
        // USDC (6 dp, $1) on a mainnet AetherPay agents pay on, per the core chain registry.
        const chain = getChain(a.network);
        return (
          a.scheme === 'exact' &&
          chain !== undefined &&
          !chain.testnet &&
          chain.usdc.decimals === 6 &&
          chain.usdc.address.toLowerCase() === a.asset.toLowerCase()
        );
      })
      .map((a) => ({
        network: a.network,
        networkName: getChain(a.network)?.name ?? a.network,
        usd: usd(a.amount),
        amount: a.amount,
        asset: a.asset,
      }))
      .sort((x, y) => (BigInt(x.amount) < BigInt(y.amount) ? -1 : 1));
    if (prices.length === 0) continue;
    endpoints.push({
      url: `${origin}${e.path}`,
      method: e.method.toUpperCase(),
      type: e.type ?? null,
      pricing: e.amount_semantics ?? e.pricing_model ?? null,
      prices,
    });
  }
  return {
    id: source.id,
    name: m.name,
    description: m.description ?? null,
    homepage: m.homepage?.startsWith('https://') ? m.homepage : null,
    docs: source.docs,
    note: source.note,
    live: m.mode === 'live',
    endpoints,
    refreshedAt: now.toISOString(),
  };
}

export class ServiceDirectory {
  private cache = new Map<string, DirectoryService>();
  private fetchedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly opts: {
      sources?: readonly DirectorySource[];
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
    await Promise.all(
      (this.opts.sources ?? DIRECTORY_SOURCES).map(async (s) => {
        try {
          const res = await f(s.manifest, {
            signal: AbortSignal.timeout(8_000),
            headers: { accept: 'application/json' },
            redirect: 'error',
          });
          if (!res.ok) return;
          const svc = normalizeManifest(s, await res.json(), new Date());
          if (svc) this.cache.set(s.id, svc);
        } catch {
          // Keep the last good copy.
        }
      }),
    );
    this.fetchedAt = Date.now();
  }
}
