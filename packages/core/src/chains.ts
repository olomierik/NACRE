/**
 * CAIP-2 chain registry for the networks AetherPay supports out of the box.
 *
 * Network ids follow CAIP-2 (`namespace:reference`), the same identifiers the x402 v2
 * protocol uses on the wire. USDC addresses match the default asset table shipped in
 * `@x402/evm` and Circle's published Solana mints.
 */

export type ChainNamespace = 'eip155' | 'solana';

/** A CAIP-2 network id, e.g. `eip155:8453` or `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`. */
export type Caip2 = `${string}:${string}`;

export interface StablecoinInfo {
  symbol: 'USDC';
  /** Token contract (EVM) or mint (Solana). */
  address: string;
  decimals: number;
  /** EIP-712 domain name/version for EIP-3009 signatures (EVM only). */
  eip712?: { name: string; version: string };
}

export interface ChainInfo {
  id: Caip2;
  namespace: ChainNamespace;
  /** Chain id (EVM) or genesis-hash prefix (Solana). */
  reference: string;
  name: string;
  /** Short slug, used in UIs and logs. */
  slug: string;
  testnet: boolean;
  usdc: StablecoinInfo;
  /** Block explorer URL for a transaction; `{tx}` is replaced. */
  explorerTx: string;
}

const SOLANA_MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const SOLANA_DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';

export const CHAINS: readonly ChainInfo[] = [
  {
    id: 'eip155:8453',
    namespace: 'eip155',
    reference: '8453',
    name: 'Base',
    slug: 'base',
    testnet: false,
    usdc: {
      symbol: 'USDC',
      address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      decimals: 6,
      eip712: { name: 'USD Coin', version: '2' },
    },
    explorerTx: 'https://basescan.org/tx/{tx}',
  },
  {
    id: 'eip155:84532',
    namespace: 'eip155',
    reference: '84532',
    name: 'Base Sepolia',
    slug: 'base-sepolia',
    testnet: true,
    usdc: {
      symbol: 'USDC',
      address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      decimals: 6,
      eip712: { name: 'USDC', version: '2' },
    },
    explorerTx: 'https://sepolia.basescan.org/tx/{tx}',
  },
  {
    id: 'eip155:42161',
    namespace: 'eip155',
    reference: '42161',
    name: 'Arbitrum One',
    slug: 'arbitrum',
    testnet: false,
    usdc: {
      symbol: 'USDC',
      address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      decimals: 6,
      eip712: { name: 'USD Coin', version: '2' },
    },
    explorerTx: 'https://arbiscan.io/tx/{tx}',
  },
  {
    id: 'eip155:421614',
    namespace: 'eip155',
    reference: '421614',
    name: 'Arbitrum Sepolia',
    slug: 'arbitrum-sepolia',
    testnet: true,
    usdc: {
      symbol: 'USDC',
      address: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
      decimals: 6,
      eip712: { name: 'USD Coin', version: '2' },
    },
    explorerTx: 'https://sepolia.arbiscan.io/tx/{tx}',
  },
  {
    id: 'eip155:137',
    namespace: 'eip155',
    reference: '137',
    name: 'Polygon',
    slug: 'polygon',
    testnet: false,
    usdc: {
      symbol: 'USDC',
      address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
      decimals: 6,
      eip712: { name: 'USD Coin', version: '2' },
    },
    explorerTx: 'https://polygonscan.com/tx/{tx}',
  },
  {
    id: 'eip155:80002',
    namespace: 'eip155',
    reference: '80002',
    name: 'Polygon Amoy',
    slug: 'polygon-amoy',
    testnet: true,
    usdc: {
      symbol: 'USDC',
      address: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582',
      decimals: 6,
      eip712: { name: 'USDC', version: '2' },
    },
    explorerTx: 'https://amoy.polygonscan.com/tx/{tx}',
  },
  {
    id: SOLANA_MAINNET,
    namespace: 'solana',
    reference: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    name: 'Solana',
    slug: 'solana',
    testnet: false,
    usdc: { symbol: 'USDC', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 },
    explorerTx: 'https://solscan.io/tx/{tx}',
  },
  {
    id: SOLANA_DEVNET,
    namespace: 'solana',
    reference: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    name: 'Solana Devnet',
    slug: 'solana-devnet',
    testnet: true,
    usdc: { symbol: 'USDC', address: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', decimals: 6 },
    explorerTx: 'https://solscan.io/tx/{tx}?cluster=devnet',
  },
];

/** Default network for new projects and examples: Base Sepolia (testnet USDC, free faucet). */
export const DEFAULT_NETWORK: Caip2 = 'eip155:84532';

export const NETWORKS = {
  base: 'eip155:8453',
  baseSepolia: 'eip155:84532',
  arbitrum: 'eip155:42161',
  arbitrumSepolia: 'eip155:421614',
  polygon: 'eip155:137',
  polygonAmoy: 'eip155:80002',
  solana: SOLANA_MAINNET,
  solanaDevnet: SOLANA_DEVNET,
} as const satisfies Record<string, Caip2>;

const BY_ID = new Map<string, ChainInfo>(CHAINS.map((c) => [c.id, c]));
const BY_SLUG = new Map<string, ChainInfo>(CHAINS.map((c) => [c.slug, c]));

// CAIP-2: namespace [-a-z0-9]{3,8}, reference [-_a-zA-Z0-9]{1,32}.
const CAIP2_RE = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;
const CAIP2_PATTERN_RE = /^[-a-z0-9]{3,8}:(\*|[-_a-zA-Z0-9]{1,32})$/;

export function isCaip2(value: string): value is Caip2 {
  return CAIP2_RE.test(value);
}

/** True for a CAIP-2 id or a namespace wildcard such as `eip155:*`. */
export function isCaip2Pattern(value: string): boolean {
  return CAIP2_PATTERN_RE.test(value);
}

export function parseCaip2(value: string): { namespace: string; reference: string } {
  if (!isCaip2(value)) throw new Error(`Invalid CAIP-2 network id: ${value}`);
  const idx = value.indexOf(':');
  return { namespace: value.slice(0, idx), reference: value.slice(idx + 1) };
}

export function getChain(network: string): ChainInfo | undefined {
  return BY_ID.get(network);
}

/** Accepts a CAIP-2 id or a slug (`base-sepolia`) and returns the CAIP-2 id. */
export function resolveNetwork(networkOrSlug: string): Caip2 {
  const bySlug = BY_SLUG.get(networkOrSlug);
  if (bySlug) return bySlug.id;
  if (isCaip2(networkOrSlug)) return networkOrSlug;
  throw new Error(`Unknown network: ${networkOrSlug}`);
}

/** Matches a network against a CAIP-2 id or namespace wildcard (`eip155:*`, `*`). */
export function matchNetwork(pattern: string, network: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith(':*')) return network.startsWith(pattern.slice(0, -1));
  return pattern === network;
}

export function explorerTxUrl(network: string, tx: string): string | undefined {
  const chain = getChain(network);
  if (!chain || !tx) return undefined;
  return chain.explorerTx.replace('{tx}', encodeURIComponent(tx));
}

function sameAddress(namespace: string, a: string, b: string): boolean {
  // EVM addresses are case-insensitive (checksum casing is optional); Solana base58 is not.
  return namespace === 'eip155' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Returns the stablecoin info if `asset` is the registry's USDC on `network`. */
export function findStablecoin(network: string, asset: string): StablecoinInfo | undefined {
  const chain = getChain(network);
  if (!chain) return undefined;
  return sameAddress(chain.namespace, chain.usdc.address, asset) ? chain.usdc : undefined;
}

/** Address comparison that respects the network's case rules. */
export function addressEquals(network: string, a: string, b: string): boolean {
  const ns = network.slice(0, network.indexOf(':'));
  return sameAddress(ns, a, b);
}
