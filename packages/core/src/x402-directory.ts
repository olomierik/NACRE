/**
 * Reading a provider's x402 manifest (`/.well-known/x402`, x402 v2, e.g.
 * https://offrouter.org/.well-known/x402) into the endpoints an AetherPay agent can pay: only
 * "exact" payments in USDC (6 decimals) on a mainnet in our chain registry.
 */
import { z } from 'zod';
import { getChain } from './chains.js';

const acceptSchema = z.object({
  scheme: z.string(),
  network: z.string(),
  asset: z.string(),
  amount: z.string().regex(/^\d{1,30}$/),
  payTo: z.string(),
});
const manifestSchema = z.object({
  x402Version: z.number().optional(),
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  homepage: z.string().max(500).optional(),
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

export interface X402Price {
  network: string;
  networkName: string;
  /** Dollars as a decimal string (display). */
  usd: string;
  /** Atomic USDC units (integer string). */
  amount: string;
  asset: string;
}

export interface X402Endpoint {
  url: string;
  method: string;
  type: string | null;
  pricing: string | null;
  /** Payment options AetherPay agents can pay, cheapest first. */
  prices: X402Price[];
}

export interface X402Manifest {
  name: string;
  description: string | null;
  homepage: string | null;
  live: boolean;
  endpoints: X402Endpoint[];
}

function usd6(amount: string): string {
  const n = BigInt(amount);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

/** The well-known manifest URL for a site: https only, path forced to /.well-known/x402. */
export function x402ManifestUrl(raw: string): string | null {
  try {
    const u = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return `${u.origin}/.well-known/x402`;
  } catch {
    return null;
  }
}

export function normalizeX402Manifest(manifestUrl: string, raw: unknown): X402Manifest | null {
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  const origin = new URL(manifestUrl).origin;
  const endpoints: X402Endpoint[] = [];
  for (const e of m.endpoints) {
    if (!e.path.startsWith('/') || e.path.startsWith('//')) continue;
    const prices = e.accepts
      .filter((a) => {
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
        usd: usd6(a.amount),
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
    name: m.name,
    description: m.description ?? null,
    homepage: m.homepage?.startsWith('https://') ? m.homepage : null,
    live: m.mode === undefined || m.mode === 'live',
    endpoints,
  };
}
