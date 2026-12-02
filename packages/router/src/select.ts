import { circuitPhase, failureRate } from './circuit.js';
import type {
  Capabilities,
  CapabilityName,
  Candidate,
  Catalog,
  CatalogModel,
  CatalogRoute,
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
  const usable: Omit<Candidate, 'score'>[] = [];
  for (const model of fits) {
    for (const route of catalog.routes) {
      if (route.modelId !== model.id || !route.active) continue;
      const provider = providersById.get(route.providerId);
      if (!provider || provider.status !== 'active') continue;
      if (missingCapability(req.needs, effectiveCapabilities(model, route)) !== null) continue;
      sawCapableRoute = true;

      const credential = ctx.credentialFor(provider);
      if (credential === null) {
        if (!provider.resaleAllowed) sawResaleBlocked = true;
        continue;
      }
      const stats = ctx.statsFor(provider.id, model.id);
      if (circuitPhase(stats.circuit, ctx.now) === 'open') continue;
      if (route.maxConcurrency !== null && stats.inFlight >= route.maxConcurrency) continue;
      usable.push({ model, provider, route, credential });
    }
  }

  if (usable.length === 0) {
    const kind = sawCapableRoute && sawResaleBlocked ? 'byok_required' : 'no_provider_available';
    return { ok: false, error: { kind, model: req.model } };
  }

  const weights: Weights = { ...DEFAULT_WEIGHTS, ...alias?.weights };
  const price = normalize(
    usable.map((c) => Number(c.route.costInMicrosPer1M + c.route.costOutMicrosPer1M)),
  );
  const latency = normalize(usable.map((c) => ctx.statsFor(c.provider.id, c.model.id).ewmaTtftMs));

  const scored: Candidate[] = usable.map((c, i) => {
    const stats = ctx.statsFor(c.provider.id, c.model.id);
    const score =
      weights.price * (price[i] as number) +
      weights.latency * (latency[i] as number) +
      weights.fail * failureRate(stats.circuit, ctx.now) +
      weights.trust * (1 - c.provider.trustScore);
    return { ...c, score };
  });

  // Requested-model candidates first, then fallback models; by score within each group.
  // Stable: ties keep alias order, then catalogue route order.
  const rank = (c: Candidate) => (fallbackModelIds.has(c.model.id) ? 1 : 0);
  const candidates = scored
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.c.score - b.c.score || a.i - b.i)
    .map(({ c }) => c);
  return { ok: true, isAlias: alias !== undefined, candidates };
}
