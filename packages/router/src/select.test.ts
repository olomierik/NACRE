import { describe, expect, it } from 'vitest';
import { newCircuit } from './circuit.js';
import {
  applyMinerPolicy,
  effectiveCapabilities,
  missingCapability,
  pickWeighted,
  selectProviders,
} from './select.js';
import type {
  Capabilities,
  Catalog,
  CatalogModel,
  CatalogProvider,
  CatalogRoute,
  CredentialSource,
  MinerPolicy,
  RouteContext,
  RouteRequest,
  RouteStats,
} from './types.js';

const ALL: Capabilities = { supportsTools: true, supportsVision: true, supportsJsonMode: true };
const NONE: Capabilities = { supportsTools: false, supportsVision: false, supportsJsonMode: false };

const model = (id: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
  id,
  slug: `vendor/${id}`,
  active: true,
  contextLength: 100_000,
  maxOutputTokens: 8_000,
  ...ALL,
  ...extra,
});
const provider = (id: string, extra: Partial<CatalogProvider> = {}): CatalogProvider => ({
  id,
  slug: id,
  kind: 'platform',
  status: 'active',
  resaleAllowed: true,
  trustScore: 1,
  ...extra,
});
const route = (
  providerId: string,
  modelId: string,
  extra: Partial<CatalogRoute> = {},
): CatalogRoute => ({
  providerId,
  modelId,
  upstreamModelName: `${providerId}:${modelId}`,
  costInMicrosPer1M: 1_000_000n,
  costOutMicrosPer1M: 2_000_000n,
  maxConcurrency: null,
  capabilityOverrides: {},
  active: true,
  ...extra,
});

const req = (model: string, extra: Partial<RouteRequest> = {}): RouteRequest => ({
  model,
  needs: NONE,
  maxOutputTokens: null,
  allowModelFallback: false,
  platformFallback: false,
  ...extra,
});

function ctx(
  opts: {
    stats?: Record<string, Partial<RouteStats>>;
    creds?: Record<string, CredentialSource | 'byok_invalid' | null>;
    now?: number;
  } = {},
): RouteContext {
  return {
    now: opts.now ?? 1_000_000,
    statsFor: (p, m) => ({
      ewmaTtftMs: null,
      circuit: newCircuit(0),
      inFlight: 0,
      ...opts.stats?.[`${p}/${m}`],
    }),
    credentialFor: (p) => {
      const c = opts.creds?.[p.id];
      if (c !== undefined) return c;
      return p.resaleAllowed ? 'platform' : null;
    },
  };
}

const ids = (r: ReturnType<typeof selectProviders>) =>
  r.ok ? r.candidates.map((c) => `${c.provider.id}/${c.model.id}`) : r.error.kind;

describe('capability helpers', () => {
  it('narrows model capabilities by route overrides', () => {
    const r = route('p', 'm', { capabilityOverrides: { supportsVision: false } });
    expect(effectiveCapabilities(ALL, r)).toEqual({ ...ALL, supportsVision: false });
    expect(
      effectiveCapabilities(
        NONE,
        route('p', 'm', { capabilityOverrides: { supportsTools: true } }),
      ),
    ).toEqual(NONE);
  });

  it('reports the first missing capability', () => {
    expect(missingCapability({ ...NONE, supportsJsonMode: true }, NONE)).toBe('supportsJsonMode');
    expect(missingCapability(ALL, ALL)).toBeNull();
  });
});

describe('selectProviders — resolution and validation', () => {
  const catalog: Catalog = {
    models: [model('a'), model('b', { supportsVision: false }), model('off', { active: false })],
    providers: [provider('p1'), provider('p2')],
    routes: [route('p1', 'a'), route('p2', 'a'), route('p1', 'b')],
    aliases: [{ alias: 'auto-x', modelIds: ['b', 'a', 'missing', 'off'] }],
  };

  it('returns model_not_found for unknown and inactive models', () => {
    expect(ids(selectProviders(req('vendor/zzz'), catalog, ctx()))).toBe('model_not_found');
    expect(ids(selectProviders(req('vendor/off'), catalog, ctx()))).toBe('model_not_found');
  });

  it('returns model_not_found for an alias whose models are all gone', () => {
    const c = { ...catalog, aliases: [{ alias: 'auto-empty', modelIds: ['off', 'missing'] }] };
    expect(ids(selectProviders(req('auto-empty'), c, ctx()))).toBe('model_not_found');
  });

  it('rejects a concrete model lacking a needed capability', () => {
    const r = selectProviders(
      req('vendor/b', { needs: { ...NONE, supportsVision: true } }),
      catalog,
      ctx(),
    );
    expect(r).toEqual({
      ok: false,
      error: { kind: 'capability_unsupported', model: 'vendor/b', capability: 'supportsVision' },
    });
  });

  it('narrows an alias to capable models', () => {
    const r = selectProviders(
      req('auto-x', { needs: { ...NONE, supportsVision: true } }),
      catalog,
      ctx(),
    );
    expect(ids(r)).toEqual(['p1/a', 'p2/a']);
    expect(r.ok && r.isAlias).toBe(true);
  });

  it('rejects max_tokens above every model limit, reporting the largest limit', () => {
    const r = selectProviders(req('auto-x', { maxOutputTokens: 9_000 }), catalog, ctx());
    expect(r).toEqual({
      ok: false,
      error: { kind: 'max_tokens_exceeded', model: 'auto-x', limit: 8_000 },
    });
    expect(
      ids(selectProviders(req('vendor/a', { maxOutputTokens: 8_000 }), catalog, ctx())),
    ).toEqual(['p1/a', 'p2/a']);
  });
});

describe('selectProviders — route filtering', () => {
  it('skips inactive routes, unknown and non-active providers, and override-incapable routes', () => {
    const catalog: Catalog = {
      models: [model('a')],
      providers: [provider('ok'), provider('paused', { status: 'paused' }), provider('novis')],
      routes: [
        route('ok', 'a'),
        route('ok', 'a', { active: false }),
        route('ghost', 'a'),
        route('paused', 'a'),
        route('novis', 'a', { capabilityOverrides: { supportsVision: false } }),
      ],
      aliases: [],
    };
    const r = selectProviders(
      req('vendor/a', { needs: { ...NONE, supportsVision: true } }),
      catalog,
      ctx(),
    );
    expect(ids(r)).toEqual(['ok/a']);
  });

  it('returns byok_required when only resale-blocked providers could serve it', () => {
    const catalog: Catalog = {
      models: [model('a')],
      providers: [provider('anth', { resaleAllowed: false })],
      routes: [route('anth', 'a')],
      aliases: [],
    };
    expect(ids(selectProviders(req('vendor/a'), catalog, ctx()))).toBe('byok_required');
    // With a BYOK credential, the same provider is usable.
    const r = selectProviders(req('vendor/a'), catalog, ctx({ creds: { anth: 'byok' } }));
    expect(r.ok && r.candidates[0]?.credential).toBe('byok');
  });

  it('returns no_provider_available when there is no route, no credential, or all are unhealthy', () => {
    const base: Catalog = {
      models: [model('a')],
      providers: [provider('p')],
      routes: [],
      aliases: [],
    };
    expect(ids(selectProviders(req('vendor/a'), base, ctx()))).toBe('no_provider_available');

    const withRoute = { ...base, routes: [route('p', 'a')] };
    expect(ids(selectProviders(req('vendor/a'), withRoute, ctx({ creds: { p: null } })))).toBe(
      'no_provider_available',
    );

    const open = { ...newCircuit(0), openUntil: 2_000_000 };
    expect(
      ids(
        selectProviders(req('vendor/a'), withRoute, ctx({ stats: { 'p/a': { circuit: open } } })),
      ),
    ).toBe('no_provider_available');
  });

  it('allows half-open circuits and respects max concurrency', () => {
    const catalog: Catalog = {
      models: [model('a')],
      providers: [provider('p1'), provider('p2')],
      routes: [route('p1', 'a', { maxConcurrency: 2 }), route('p2', 'a', { maxConcurrency: 2 })],
      aliases: [],
    };
    const halfOpen = { ...newCircuit(0), openUntil: 999_999 };
    const r = selectProviders(
      req('vendor/a'),
      catalog,
      ctx({ stats: { 'p1/a': { circuit: halfOpen }, 'p2/a': { inFlight: 2 } } }),
    );
    expect(ids(r)).toEqual(['p1/a']);
  });
});

describe('selectProviders — scoring', () => {
  const catalog: Catalog = {
    models: [model('a')],
    providers: [
      provider('cheap'),
      provider('fast'),
      provider('flaky'),
      provider('shady', { trustScore: 0.2 }),
    ],
    routes: [
      route('cheap', 'a', { costInMicrosPer1M: 100n, costOutMicrosPer1M: 100n }),
      route('fast', 'a', { costInMicrosPer1M: 900n, costOutMicrosPer1M: 900n }),
      route('flaky', 'a', { costInMicrosPer1M: 100n, costOutMicrosPer1M: 100n }),
      route('shady', 'a', { costInMicrosPer1M: 100n, costOutMicrosPer1M: 100n }),
    ],
    aliases: [],
  };
  const flakyCircuit = { ...newCircuit(999_000), windowTotal: 10, windowFailures: 2 };
  const stats = {
    'cheap/a': { ewmaTtftMs: 900 },
    'fast/a': { ewmaTtftMs: 100 },
    'flaky/a': { ewmaTtftMs: 900, circuit: flakyCircuit },
  };

  it('ranks by price, latency, failure rate and trust (lower is better)', () => {
    const r = selectProviders(req('vendor/a'), catalog, ctx({ stats }));
    expect(ids(r)).toEqual(['shady/a', 'cheap/a', 'flaky/a', 'fast/a']);
    if (r.ok) {
      const byId = Object.fromEntries(r.candidates.map((c) => [c.provider.id, c.score]));
      expect(byId.cheap).toBeCloseTo(0.3); // price 0 + latency 1·0.3 + 0 + 0
      expect(byId.shady).toBeCloseTo(0.15 + 0.08); // unknown latency 0.5·0.3 + trust 0.8·0.1
      expect(byId.flaky).toBeCloseTo(0.3 + 0.04); // + failRate 0.2·0.2
      expect(byId.fast).toBeCloseTo(0.4); // price 1·0.4
    }
  });

  it('uses alias weights', () => {
    const c = {
      ...catalog,
      aliases: [{ alias: 'auto-fast', modelIds: ['a'], weights: { price: 0, latency: 1 } }],
    };
    const r = selectProviders(req('auto-fast'), c, ctx({ stats }));
    expect(ids(r)[0]).toBe('fast/a');
  });

  it('keeps catalogue order on ties and treats equal values as zero spread', () => {
    const tie: Catalog = {
      models: [model('a')],
      providers: [provider('x'), provider('y')],
      routes: [route('x', 'a'), route('y', 'a')],
      aliases: [],
    };
    const r = selectProviders(
      req('vendor/a'),
      tie,
      ctx({ stats: { 'x/a': { ewmaTtftMs: 5 }, 'y/a': { ewmaTtftMs: 5 } } }),
    );
    expect(ids(r)).toEqual(['x/a', 'y/a']);
    expect(r.ok && r.candidates.every((c) => c.score === 0)).toBe(true);
  });
});

describe('selectProviders — model fallback', () => {
  const catalog: Catalog = {
    models: [model('a'), model('b'), model('c')],
    providers: [provider('p')],
    routes: [
      route('p', 'a', { costInMicrosPer1M: 900n }),
      route('p', 'b', { costInMicrosPer1M: 1n }),
      route('p', 'c'),
    ],
    aliases: [{ alias: 'auto-group', modelIds: ['b', 'a'] }],
  };

  it('never switches a concrete model unless the account allows it', () => {
    expect(ids(selectProviders(req('vendor/a'), catalog, ctx()))).toEqual(['p/a']);
  });

  it('with allowModelFallback, tries the requested model first, then its alias group', () => {
    const r = selectProviders(req('vendor/a', { allowModelFallback: true }), catalog, ctx());
    expect(ids(r)).toEqual(['p/a', 'p/b']);
    expect(r.ok && r.isAlias).toBe(false);
  });

  it('with allowModelFallback but no group, stays on the requested model', () => {
    expect(
      ids(selectProviders(req('vendor/c', { allowModelFallback: true }), catalog, ctx())),
    ).toEqual(['p/c']);
  });
});

describe('selectProviders — BYOK credential policy', () => {
  // `byok` serves the model on the account's own key; `plat` on the platform key.
  const catalog: Catalog = {
    models: [model('a')],
    providers: [provider('plat'), provider('byok', { resaleAllowed: false })],
    routes: [
      route('plat', 'a', { costInMicrosPer1M: 1n, costOutMicrosPer1M: 1n }),
      route('byok', 'a', { costInMicrosPer1M: 900n, costOutMicrosPer1M: 900n }),
    ],
    aliases: [],
  };

  it('uses only the account key when it has one (no silent platform fallback)', () => {
    const r = selectProviders(req('vendor/a'), catalog, ctx({ creds: { byok: 'byok' } }));
    expect(ids(r)).toEqual(['byok/a']);
  });

  it('with platform fallback allowed, prefers the account key even when platform is cheaper', () => {
    const r = selectProviders(
      req('vendor/a', { platformFallback: true }),
      catalog,
      ctx({ creds: { byok: 'byok' } }),
    );
    expect(ids(r)).toEqual(['byok/a', 'plat/a']);
  });

  it('reports an invalid account key instead of falling back to platform', () => {
    const r = selectProviders(req('vendor/a'), catalog, ctx({ creds: { byok: 'byok_invalid' } }));
    expect(r).toEqual({
      ok: false,
      error: { kind: 'byok_invalid', model: 'vendor/a', providerIds: ['byok'] },
    });
  });

  it('falls back to platform past an invalid key only when allowed', () => {
    const r = selectProviders(
      req('vendor/a', { platformFallback: true }),
      catalog,
      ctx({ creds: { byok: 'byok_invalid' } }),
    );
    expect(ids(r)).toEqual(['plat/a']);
  });

  it('keeps blocking platform when the account key provider is unhealthy', () => {
    const open = { ...newCircuit(0), openUntil: 2_000_000 };
    const r = selectProviders(
      req('vendor/a'),
      catalog,
      ctx({ creds: { byok: 'byok' }, stats: { 'byok/a': { circuit: open } } }),
    );
    expect(ids(r)).toBe('no_provider_available');
  });

  it('is unaffected when the account has no keys', () => {
    expect(ids(selectProviders(req('vendor/a'), catalog, ctx()))).toEqual(['plat/a']);
  });
});

describe('miner share', () => {
  // Miner endpoints have resaleAllowed false but are always usable with credits.
  const minerCtx = (extra: Parameters<typeof ctx>[0] = {}) =>
    ctx({ ...extra, creds: { m1: 'platform', m2: 'platform', ...extra.creds } });
  const catalog: Catalog = {
    models: [model('a'), model('pearl')],
    providers: [
      provider('p1'),
      provider('p2'),
      provider('m1', { kind: 'miner', resaleAllowed: false, trustScore: 0.2 }),
      provider('m2', { kind: 'miner', resaleAllowed: false, trustScore: 0.6 }),
    ],
    routes: [
      route('p1', 'a'),
      route('p2', 'a', { costInMicrosPer1M: 5_000_000n }),
      route('m1', 'a', { costInMicrosPer1M: 0n, costOutMicrosPer1M: 0n }),
      route('m2', 'a', { costInMicrosPer1M: 0n, costOutMicrosPer1M: 0n }),
      route('m1', 'pearl'),
      route('m2', 'pearl'),
    ],
    aliases: [],
  };
  const policy = (roll: [number, number], extra: Partial<MinerPolicy> = {}): MinerPolicy => ({
    share: 0.1,
    roll,
    minTrust: 0,
    ...extra,
  });

  it('never selects miners without a policy', () => {
    expect(ids(selectProviders(req('vendor/a'), catalog, minerCtx()))).toEqual(['p1/a', 'p2/a']);
    expect(ids(selectProviders(req('vendor/pearl'), catalog, minerCtx()))).toBe(
      'no_provider_available',
    );
  });

  it('sends a request to a miner only when the draw falls inside the share', () => {
    const out = selectProviders(req('vendor/a', { miners: policy([0.5, 0]) }), catalog, minerCtx());
    expect(ids(out)).toEqual(['p1/a', 'p2/a']);
    const inShare = selectProviders(
      req('vendor/a', { miners: policy([0.05, 0]) }),
      catalog,
      minerCtx(),
    );
    // The chosen miner first, then platform fallbacks; the other miner is left out.
    expect(ids(inShare)).toEqual(['m1/a', 'p1/a', 'p2/a']);
  });

  it('picks miners in proportion to trust', () => {
    // Weights 0.2 and 0.6: the first quarter of the second draw picks m1, the rest m2.
    const pick = (r: number) =>
      ids(selectProviders(req('vendor/a', { miners: policy([0, r]) }), catalog, minerCtx()))[0];
    expect(pick(0)).toBe('m1/a');
    expect(pick(0.24)).toBe('m1/a');
    expect(pick(0.26)).toBe('m2/a');
    expect(pick(0.99)).toBe('m2/a');
  });

  it('gives miner-only models to miners every time, other miners as fallbacks', () => {
    const out = selectProviders(
      req('vendor/pearl', { miners: policy([0.99, 0.9]) }),
      catalog,
      minerCtx(),
    );
    expect(ids(out)).toEqual(['m2/pearl', 'm1/pearl']);
  });

  it('keeps premium traffic off low-trust miners', () => {
    const premium = policy([0, 0], { minTrust: 0.5 });
    expect(ids(selectProviders(req('vendor/a', { miners: premium }), catalog, minerCtx()))[0]).toBe(
      'm2/a',
    );
    const strict = policy([0, 0], { minTrust: 0.9 });
    expect(ids(selectProviders(req('vendor/a', { miners: strict }), catalog, minerCtx()))).toEqual([
      'p1/a',
      'p2/a',
    ]);
    expect(ids(selectProviders(req('vendor/pearl', { miners: strict }), catalog, minerCtx()))).toBe(
      'no_provider_available',
    );
  });

  it('skips miners that are not active, circuit-broken or without a credential', () => {
    const paused: Catalog = {
      ...catalog,
      providers: catalog.providers.map((p) =>
        p.id === 'm2' ? { ...p, status: 'paused' as const } : p,
      ),
    };
    expect(
      ids(selectProviders(req('vendor/pearl', { miners: policy([0, 0.9]) }), paused, minerCtx())),
    ).toEqual(['m1/pearl']);
    const broken = minerCtx({
      stats: { 'm1/pearl': { circuit: { ...newCircuit(0), openUntil: 2_000_000 } } },
      creds: { m2: null },
    });
    expect(
      ids(selectProviders(req('vendor/pearl', { miners: policy([0, 0]) }), catalog, broken)),
    ).toBe('no_provider_available');
  });

  it('puts the account’s own keys before a chosen miner', () => {
    const out = selectProviders(
      req('vendor/a', { miners: policy([0, 0]), platformFallback: true }),
      catalog,
      minerCtx({ creds: { p2: 'byok' } }),
    );
    expect(ids(out)).toEqual(['p2/a', 'm1/a', 'p1/a']);
    // Without platform fallback a BYOK account never lands on a miner (credits).
    const own = selectProviders(
      req('vendor/a', { miners: policy([0, 0]) }),
      catalog,
      minerCtx({ creds: { p2: 'byok' } }),
    );
    expect(ids(own)).toEqual(['p2/a']);
  });

  it('applyMinerPolicy and pickWeighted edge cases', () => {
    expect(applyMinerPolicy([], policy([0, 0]))).toEqual({ allowed: [], chosenMiner: null });
    const items = [{ provider: { trustScore: 0 } }, { provider: { trustScore: 0 } }];
    // Zero trust still gets the floor weight; a roll of 1 (never drawn) lands on the last.
    expect(pickWeighted(items, 0.4)).toBe(items[0]);
    expect(pickWeighted(items, 0.6)).toBe(items[1]);
    expect(pickWeighted(items, 1)).toBe(items[1]);
  });

  it('pickWeighted favours cheaper listings at equal trust (M18)', () => {
    const route = (inP: bigint, outP: bigint) => ({
      costInMicrosPer1M: inP,
      costOutMicrosPer1M: outP,
    });
    // Half the price → twice the weight: weights 1 and 2, so the split point is 1/3.
    const items = [
      { provider: { trustScore: 1 }, route: route(2_000_000n, 2_000_000n) },
      { provider: { trustScore: 1 }, route: route(1_000_000n, 1_000_000n) },
    ];
    expect(pickWeighted(items, 0.32)).toBe(items[0]);
    expect(pickWeighted(items, 0.34)).toBe(items[1]);
    // Trust still counts: half the trust cancels half the price.
    const mixed = [
      { provider: { trustScore: 1 }, route: route(2_000_000n, 2_000_000n) },
      { provider: { trustScore: 0.5 }, route: route(1_000_000n, 1_000_000n) },
    ];
    expect(pickWeighted(mixed, 0.49)).toBe(mixed[0]);
    expect(pickWeighted(mixed, 0.51)).toBe(mixed[1]);
    // A free route (price 0) counts at full weight for price.
    const free = [
      { provider: { trustScore: 1 }, route: route(0n, 0n) },
      { provider: { trustScore: 1 }, route: route(1n, 1n) },
    ];
    expect(pickWeighted(free, 0.49)).toBe(free[0]);
    expect(pickWeighted(free, 0.51)).toBe(free[1]);
  });
});
