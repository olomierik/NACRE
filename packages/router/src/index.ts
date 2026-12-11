export {
  SmartFacilitatorRouter,
  NoFacilitatorError,
  STRATEGY_WEIGHTS,
  feeFor,
  isRefusedBeforeSend,
  paymentKey,
  type FacilitatorEndpoint,
  type FacilitatorFee,
  type RouteDecision,
  type RoutingStrategy,
  type RoutingWeights,
  type SmartRouterOptions,
} from './router.js';
export {
  DEFAULT_BREAKER,
  FacilitatorStats,
  type BreakerOptions,
  type BreakerState,
  type FacilitatorHealth,
} from './stats.js';

import type { FacilitatorEndpoint } from './router.js';

/**
 * The public x402.org facilitator (testnets: Base Sepolia, Solana devnet; free).
 * Add mainnet facilitators (e.g. Coinbase CDP) with their own URL, auth headers and fee.
 */
export const X402_ORG_FACILITATOR: FacilitatorEndpoint = {
  id: 'x402-org',
  name: 'x402.org (testnet)',
  url: 'https://x402.org/facilitator',
  fee: {},
};

/** Parses `DEFAULT_FACILITATORS`-style JSON (array of endpoints) with basic validation. */
export function parseFacilitatorList(json: string): FacilitatorEndpoint[] {
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) throw new Error('Facilitator list must be a JSON array');
  return raw.map((item: unknown, i) => {
    if (typeof item !== 'object' || item === null)
      throw new Error(`Facilitator #${i} is not an object`);
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.url !== 'string') {
      throw new Error(`Facilitator #${i} needs string "id" and "url"`);
    }
    const url = new URL(o.url);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      throw new Error(`Facilitator ${o.id} must use https`);
    }
    const ep: FacilitatorEndpoint = { id: o.id, url: o.url };
    if (typeof o.name === 'string') ep.name = o.name;
    if (typeof o.fee === 'object' && o.fee !== null) ep.fee = o.fee;
    if (Array.isArray(o.networks))
      ep.networks = o.networks.filter((n): n is string => typeof n === 'string');
    if (typeof o.priority === 'number') ep.priority = o.priority;
    if (typeof o.timeoutMs === 'number') ep.timeoutMs = o.timeoutMs;
    return ep;
  });
}
