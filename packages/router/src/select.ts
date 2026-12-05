import { circuitPhase, failureRate } from './circuit.js';
import type {
  Capabilities,
  CapabilityName,
  Candidate,
  Catalog,
  CatalogModel,
  CatalogRoute,
  MinerPolicy,
  RouteContext,
  RouteRequest,
  RouteResult,
  Weights,
} from './types.js';

export const DEFAULT_WEIGHTS: Weights = { price: 0.4, latency: 0.3, fail: 0.2, trust: 0.1 };

const CAPABILITIES: CapabilityName[] = ['supportsTools', 'supportsVision', 'supportsJsonMode'];

/** What a route can actually do: the model's capabilities narrowed by route overrides. */
export function effectiveCapabilities(model: Capabilities, route: CatalogRoute): Capabilities {
  const o = route.capabilityOverrides;
  return {
    supportsTools: model.supportsTools && o.supportsTools !== false,
    supportsVision: model.supportsVision && o.supportsVision !== false,
    supportsJsonMode: model.supportsJsonMode && o.supportsJsonMode !== false,
  };
}

/** The first capability the request needs that `caps` lacks, or null. */
export function missingCapability(needs: Capabilities, caps: Capabilities): CapabilityName | null {
  return CAPABILITIES.find((c) => needs[c] && !caps[c]) ?? null;
}

function normalize(values: (number | null)[]): number[] {
  const known = values.filter((v): v is number => v !== null);
  const min = Math.min(...known);
  const max = Math.max(...known);
  return values.map((v) => {
    if (v === null) return 0.5; // unknown latency: neutral
    return max === min ? 0 : (v - min) / (max - min);
  });
}

/**
 * Decide which providers may serve a request, best first. Pure: all state (stats,
 * credentials, time) comes in through `ctx`. Lower score is better:
 *   w_price·normPrice + w_latency·normTTFT + w_fail·failRate + w_trust·(1 − trust)
 */
export function selectProviders(
  req: RouteRequest,
  catalog: Catalog,
  ctx: RouteContext,
): RouteResult {
  const modelsById = new Map(catalog.models.map((m) => [m.id, m]));
  const providersById = new Map(catalog.providers.map((p) => [p.id, p]));
  const alias = catalog.aliases.find((a) => a.alias === req.model);

  const resolve = (ids: string[]) =>
    ids
      .map((id) => modelsById.get(id))
      .filter((m): m is CatalogModel => m !== undefined && m.active);

  let models: CatalogModel[];
  // Models the client did not name; only tried after the requested model's providers.
  let fallbackModelIds = new Set<string>();
  if (alias) {
    models = resolve(alias.modelIds);
  } else {
    const model = catalog.models.find((m) => m.slug === req.model && m.active);
    if (!model) return { ok: false, error: { kind: 'model_not_found', model: req.model } };
    models = [model];
    if (req.allowModelFallback) {
      // Equivalents = other members of the first alias group containing this model.
      const group = catalog.aliases.find((a) => a.modelIds.includes(model.id));
      const others = resolve(group?.modelIds ?? []).filter((m) => m.id !== model.id);
      fallbackModelIds = new Set(others.map((m) => m.id));
      models = [model, ...others];
    }
  }
  if (models.length === 0)
    return { ok: false, error: { kind: 'model_not_found', model: req.model } };

  // Model-level checks. The requested model decides client errors; fallbacks just narrow.
  const capable = models.filter((m) => missingCapability(req.needs, m) === null);
  if (capable.length === 0) {
    const first = models[0] as CatalogModel;
    return {
      ok: false,
      error: {
        kind: 'capability_unsupported',
        model: req.model,
        capability: missingCapability(req.needs, first) as CapabilityName,
      },
    };
  }
  const fits = capable.filter(
    (m) => req.maxOutputTokens === null || req.maxOutputTokens <= m.maxOutputTokens,
  );
  if (fits.length === 0) {
    const limit = Math.max(...capable.map((m) => m.maxOutputTokens));
    return { ok: false, error: { kind: 'max_tokens_exceeded', model: req.model, limit } };
  }

  // Route-level filtering.
  let sawCapableRoute = false;
  let sawResaleBlocked = false;
  let byokConfigured = false;
  const invalidByok = new Set<string>();
  const usable: Omit<Candidate, 'score'>[] = [];
  for (const model of fits) {
    for (const route of catalog.routes) {
      if (route.modelId !== model.id || !route.active) continue;
      const provider = providersById.get(route.providerId);
      if (!provider || provider.status !== 'active') continue;
      if (missingCapability(req.needs, effectiveCapabilities(model, route)) !== null) continue;
      sawCapableRoute = true;

      const credential = ctx.credentialFor(provider);
      if (credential === 'byok_invalid') {
        byokConfigured = true;
        invalidByok.add(provider.id);
        continue;
      }
      if (credential === null) {
        // Miners never take the account's own key, so they can't make it "required".
        if (!provider.resaleAllowed && provider.kind !== 'miner') sawResaleBlocked = true;
        continue;
      }
      if (credential === 'byok') byokConfigured = true;
      const stats = ctx.statsFor(provider.id, model.id);
      if (circuitPhase(stats.circuit, ctx.now) === 'open') continue;
      if (route.maxConcurrency !== null && stats.inFlight >= route.maxConcurrency) continue;
      usable.push({ model, provider, route, credential });
    }
  }

  // An account with its own key in play never lands on platform billing unless it opted in.
  const credentialOk =
    byokConfigured && !req.platformFallback
      ? usable.filter((c) => c.credential === 'byok')
      : usable;
  const { allowed, chosenMiner } = applyMinerPolicy(credentialOk, req.miners);

  if (allowed.length === 0) {
    if (invalidByok.size > 0) {
      return {
        ok: false,
        error: { kind: 'byok_invalid', model: req.model, providerIds: [...invalidByok] },
      };
    }
    const kind = sawCapableRoute && sawResaleBlocked ? 'byok_required' : 'no_provider_available';
    return { ok: false, error: { kind, model: req.model } };
  }

  const weights: Weights = { ...DEFAULT_WEIGHTS, ...alias?.weights };
  const price = normalize(
    allowed.map((c) => Number(c.route.costInMicrosPer1M + c.route.costOutMicrosPer1M)),
  );
  const latency = normalize(allowed.map((c) => ctx.statsFor(c.provider.id, c.model.id).ewmaTtftMs));

  const scored: Candidate[] = allowed.map((c, i) => {
    const stats = ctx.statsFor(c.provider.id, c.model.id);
    const score =
      weights.price * (price[i] as number) +
      weights.latency * (latency[i] as number) +
      weights.fail * failureRate(stats.circuit, ctx.now) +
      weights.trust * (1 - c.provider.trustScore);
    return { ...c, score };
  });

  // Requested-model candidates first, then fallback models; within each, the account's own
  // keys before platform keys; then by score. Stable: ties keep alias, then catalogue order.
  const modelRank = (c: Candidate) => (fallbackModelIds.has(c.model.id) ? 1 : 0);
  const credentialRank = (c: Candidate) => (c.credential === 'byok' ? 0 : 1);
  // The miner picked for this request goes before platform providers (it won the draw).
  const minerRank = (c: Candidate) => (c.route === chosenMiner?.route ? 0 : 1);
  const candidates = scored
    .map((c, i) => ({ c, i }))
    .sort(
      (a, b) =>
        modelRank(a.c) - modelRank(b.c) ||
        credentialRank(a.c) - credentialRank(b.c) ||
        minerRank(a.c) - minerRank(b.c) ||
        a.c.score - b.c.score ||
        a.i - b.i,
    )
    .map(({ c }) => c);
  return { ok: true, isAlias: alias !== undefined, candidates };
}

type Usable = Omit<Candidate, 'score'>;

/**
 * Miner share (ARCHITECTURE "Routing"): a request goes to a miner with probability
 * `share` when non-miner providers can serve it, and always when only miners can. Among
 * eligible miners the pick is weighted by trust score and price (`pickWeighted`), so
 * trusted, cheaper listings get more of the miner share. When the draw goes to the platform, miners are left out entirely; when it
 * goes to a miner, the fallbacks are platform providers (or, for miner-only models, the
 * other miners).
 */
export function applyMinerPolicy(
  usable: Usable[],
  policy: MinerPolicy | undefined,
): { allowed: Usable[]; chosenMiner: Usable | null } {
  const others = usable.filter((c) => c.provider.kind !== 'miner');
  if (!policy) return { allowed: others, chosenMiner: null };
  const miners = usable.filter(
    (c) => c.provider.kind === 'miner' && c.provider.trustScore >= policy.minTrust,
  );
  if (miners.length === 0) return { allowed: others, chosenMiner: null };
  const minerOnly = others.length === 0;
  if (!minerOnly && !(policy.roll[0] < policy.share)) return { allowed: others, chosenMiner: null };
  const chosen = pickWeighted(miners, policy.roll[1]);
  return { allowed: minerOnly ? miners : [chosen, ...others], chosenMiner: chosen };
}

/**
 * Pick one miner, with probability proportional to its trust score (floor 0.01) times how
 * cheap its price is relative to the dearest candidate (GPU marketplace, M18): at equal
 * trust, a listing at half the price is picked twice as often. Items without a route or
 * with a zero price count at full weight for price.
 */
export function pickWeighted<
  T extends {
    provider: { trustScore: number };
    route?: { costInMicrosPer1M: bigint; costOutMicrosPer1M: bigint };
  },
>(items: T[], roll: number): T {
  const priceOf = (t: T) =>
    t.route ? Number(t.route.costInMicrosPer1M + t.route.costOutMicrosPer1M) : 0;
  const dearest = Math.max(0, ...items.map(priceOf));
  const weight = (t: T) => {
    const p = priceOf(t);
    return Math.max(t.provider.trustScore, 0.01) * (p > 0 ? dearest / p : 1);
  };
  const total = items.reduce((sum, t) => sum + weight(t), 0);
  let point = roll * total;
  for (const t of items) {
    point -= weight(t);
    if (point < 0) return t;
  }
  return items[items.length - 1] as T;
}
