/** Capabilities a request may need and a model/route may offer. */
export interface Capabilities {
  supportsTools: boolean;
  supportsVision: boolean;
  supportsJsonMode: boolean;
}
export type CapabilityName = keyof Capabilities;

export interface CatalogModel extends Capabilities {
  id: string;
  slug: string;
  active: boolean;
  contextLength: number;
  maxOutputTokens: number;
}

export interface CatalogProvider {
  id: string;
  slug: string;
  kind: 'platform' | 'miner';
  status: 'active' | 'paused' | 'suspended';
  resaleAllowed: boolean;
  /** 0..1 */
  trustScore: number;
}

export interface CatalogRoute {
  providerId: string;
  modelId: string;
  upstreamModelName: string;
  /** Integer micro-dollars per 1M tokens. */
  costInMicrosPer1M: bigint;
  costOutMicrosPer1M: bigint;
  maxConcurrency: number | null;
  capabilityOverrides: Partial<Capabilities>;
  active: boolean;
}

export interface Weights {
  price: number;
  latency: number;
  fail: number;
  trust: number;
}

export interface CatalogAlias {
  alias: string;
  /** Ordered Model ids. */
  modelIds: string[];
  weights?: Partial<Weights>;
}

export interface Catalog {
  models: CatalogModel[];
  providers: CatalogProvider[];
  routes: CatalogRoute[];
  aliases: CatalogAlias[];
}

export interface RouteRequest {
  /** Unified model slug or alias, as sent by the client. */
  model: string;
  needs: Capabilities;
  /** Requested max output tokens, if any. */
  maxOutputTokens: number | null;
  /** Account setting: may a concrete-model request fall back to a different model? */
  allowModelFallback: boolean;
  /**
   * Account setting: when the account has its own key (BYOK) for a provider that can serve
   * this request, may we still use paid platform keys? Off by default: we never silently
   * move a BYOK user onto platform billing.
   */
  platformFallback: boolean;
  /**
   * Miner traffic policy (ARCHITECTURE "Miner share"). Without it, miner endpoints are
   * never selected.
   */
  miners?: MinerPolicy;
}

export interface MinerPolicy {
  /**
   * Fraction (0..1) of requests offered to a miner when other providers can also serve the
   * model. Models only miners serve go to miners every time.
   */
  share: number;
  /** Two uniform draws in [0, 1): whether this request goes to a miner, then which miner. */
  roll: readonly [number, number];
  /** Only miners at or above this trust score may serve this request (premium traffic). */
  minTrust: number;
}

export type CircuitPhase = 'closed' | 'open' | 'half_open';

export interface CircuitState {
  consecutiveFailures: number;
  windowStart: number;
  windowTotal: number;
  windowFailures: number;
  /** Epoch ms until which the circuit is open; null when closed. */
  openUntil: number | null;
}

export interface RouteStats {
  /** EWMA of time to first token (ms); null when unknown. */
  ewmaTtftMs: number | null;
  circuit: CircuitState;
  inFlight: number;
}

export type CredentialSource = 'platform' | 'byok';

export interface RouteContext {
  now: number;
  statsFor(providerId: string, modelId: string): RouteStats;
  /**
   * Which credential would be used for this provider: 'byok' / 'platform', 'byok_invalid'
   * when the account's own key for it was rejected, or null if none is usable.
   */
  credentialFor(provider: CatalogProvider): CredentialSource | 'byok_invalid' | null;
}

export interface Candidate {
  model: CatalogModel;
  provider: CatalogProvider;
  route: CatalogRoute;
  credential: CredentialSource;
  score: number;
}

export type RouteError =
  | { kind: 'model_not_found'; model: string }
  | { kind: 'capability_unsupported'; model: string; capability: CapabilityName }
  | { kind: 'max_tokens_exceeded'; model: string; limit: number }
  | { kind: 'byok_required'; model: string }
  | { kind: 'byok_invalid'; model: string; providerIds: string[] }
  | { kind: 'no_provider_available'; model: string };

export type RouteResult =
  { ok: true; isAlias: boolean; candidates: Candidate[] } | { ok: false; error: RouteError };
