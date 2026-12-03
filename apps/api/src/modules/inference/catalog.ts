import type { AdapterKind } from '@nacre/providers';
import type { Catalog, CatalogAlias } from '@nacre/router';
import { z } from 'zod';
import type { Db } from '../../lib/db.js';

/** Provider details the gateway needs beyond what the router sees. */
export interface ProviderInfo {
  id: string;
  slug: string;
  kind: 'platform' | 'miner';
  /** Set for miner endpoints: who earns for the requests they serve. */
  minerId: string | null;
  name: string;
  adapter: AdapterKind;
  baseUrl: string;
  extraHeaders: Record<string, string>;
  unsupportedParams: string[];
  firstTokenTimeoutMs: number;
  platformKey: { ciphertext: Buffer; wrappedDataKey: Buffer } | null;
}

export interface LoadedCatalog {
  router: Catalog;
  providers: Map<string, ProviderInfo>;
  /** For /v1/models and the dashboard catalogue. */
  modelMeta: Map<string, { vendor: string; displayName: string; createdAt: Date }>;
  aliasMeta: Map<string, { createdAt: Date }>;
  /** Prices we charge, per model id. */
  prices: Map<string, { inMicrosPer1M: bigint; outMicrosPer1M: bigint }>;
}

const headersSchema = z.record(z.string(), z.string()).catch({});
const overridesSchema = z
  .object({
    supportsTools: z.boolean().optional(),
    supportsVision: z.boolean().optional(),
    supportsJsonMode: z.boolean().optional(),
  })
  .catch({});
const policySchema = z
  .object({
    weights: z
      .object({
        price: z.number().optional(),
        latency: z.number().optional(),
        fail: z.number().optional(),
        trust: z.number().optional(),
      })
      .optional(),
  })
  .catch({});

function stripUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

const ROUTABLE_PROVIDER = {
  OR: [
    { kind: 'platform' as const },
    { kind: 'miner' as const, onboardedAt: { not: null }, miner: { status: 'active' as const } },
  ],
};

export async function loadCatalog(db: Db): Promise<LoadedCatalog> {
  const [models, providers, routes, aliases] = await Promise.all([
    db.model.findMany({ orderBy: { slug: 'asc' } }),
    // Miner endpoints route only once onboarded and while their miner is active; the router
    // then applies the miner share policy and their status/trust.
    db.provider.findMany({ where: ROUTABLE_PROVIDER, orderBy: { slug: 'asc' } }),
    db.providerModel.findMany({
      where: { provider: ROUTABLE_PROVIDER },
      orderBy: [{ modelId: 'asc' }, { providerId: 'asc' }],
    }),
    db.modelAlias.findMany({ orderBy: { alias: 'asc' } }),
  ]);

  const router: Catalog = {
    models: models.map((m) => ({
      id: m.id,
      slug: m.slug,
      active: m.active,
      contextLength: m.contextLength,
      maxOutputTokens: m.maxOutputTokens,
      supportsTools: m.supportsTools,
      supportsVision: m.supportsVision,
      supportsJsonMode: m.supportsJsonMode,
    })),
    providers: providers.map((p) => ({
      id: p.id,
      slug: p.slug,
      kind: p.kind,
      status: p.status,
      resaleAllowed: p.resaleAllowed,
      trustScore: p.trustScore,
    })),
    routes: routes.map((r) => ({
      providerId: r.providerId,
      modelId: r.modelId,
      upstreamModelName: r.upstreamModelName,
      costInMicrosPer1M: r.costInMicrosPer1M,
      costOutMicrosPer1M: r.costOutMicrosPer1M,
      maxConcurrency: r.maxConcurrency,
      capabilityOverrides: stripUndefined(overridesSchema.parse(r.capabilityOverrides)),
      active: r.active,
    })),
    aliases: aliases.map((a): CatalogAlias => {
      const weights = policySchema.parse(a.policy).weights;
      return {
        alias: a.alias,
        modelIds: a.modelIds,
        ...(weights ? { weights: stripUndefined(weights) } : {}),
      };
    }),
  };

  return {
    router,
    providers: new Map(
      providers.map((p) => [
        p.id,
        {
          id: p.id,
          slug: p.slug,
          kind: p.kind,
          minerId: p.minerId,
          name: p.name,
          adapter: p.adapter,
          baseUrl: p.baseUrl,
          extraHeaders: headersSchema.parse(p.extraHeaders),
          unsupportedParams: p.unsupportedParams,
          firstTokenTimeoutMs: p.firstTokenTimeoutMs,
          platformKey:
            p.platformKeyCiphertext && p.platformKeyWrappedKey
              ? {
                  ciphertext: Buffer.from(p.platformKeyCiphertext),
                  wrappedDataKey: Buffer.from(p.platformKeyWrappedKey),
                }
              : null,
        },
      ]),
    ),
    modelMeta: new Map(
      models.map((m) => [
        m.id,
        { vendor: m.vendor, displayName: m.displayName, createdAt: m.createdAt },
      ]),
    ),
    aliasMeta: new Map(aliases.map((a) => [a.alias, { createdAt: a.createdAt }])),
    prices: new Map(
      models.map((m) => [
        m.id,
        { inMicrosPer1M: m.inputPriceMicrosPer1M, outMicrosPer1M: m.outputPriceMicrosPer1M },
      ]),
    ),
  };
}

/** Small in-process cache; admins' catalogue edits apply within `ttlMs`. */
export function catalogCache(db: Db, ttlMs = 15_000) {
  let cached: { at: number; value: Promise<LoadedCatalog> } | null = null;
  return {
    get(): Promise<LoadedCatalog> {
      const now = Date.now();
      if (!cached || now - cached.at > ttlMs) {
        const value = loadCatalog(db);
        cached = { at: now, value };
        value.catch(() => {
          cached = null;
        });
      }
      return cached.value;
    },
    invalidate(): void {
      cached = null;
    },
  };
}
export type CatalogCache = ReturnType<typeof catalogCache>;
