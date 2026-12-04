import { createHash } from 'node:crypto';

/** Anonymised, stable provider id (also sent as the x-nacre-provider header). */
export const anonProvider = (providerId: string) =>
  `p_${createHash('sha256').update(providerId).digest('hex').slice(0, 12)}`;

/**
 * How a provider is shown to customers. Third-party API providers are named (their names
 * already appear in ledger descriptions, and BYOK users pick them by name). Compute-network
 * miners (Phase 2) stay anonymous: only the hashed id is ever shown.
 */
export const MINER_NETWORK_NAME = 'Erica CFO Labs compute network';

export function providerLabel(p: { id: string; kind: string; slug: string; name: string }): {
  slug: string;
  name: string;
} {
  if (p.kind === 'miner') {
    const id = anonProvider(p.id);
    return { slug: id, name: MINER_NETWORK_NAME };
  }
  return { slug: p.slug, name: p.name };
}
