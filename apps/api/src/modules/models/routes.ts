import type { FastifyInstance } from 'fastify';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import type { Db } from '../../lib/db.js';
import { credentialFor, loadRoutingState } from '../byok/state.js';
import type { CatalogCache } from '../inference/catalog.js';
import { MINER_NETWORK_NAME, providerLabel } from '../usage/provider-label.js';

export interface ModelsDeps {
  db: Db;
  guards: AuthGuards;
  catalog: CatalogCache;
}

/**
 * The model catalogue for the dashboard: every active model with our list price,
 * capabilities and how this account can reach it. Prices come from the database (rule 11).
 */
type Catalog = Awaited<ReturnType<CatalogCache['get']>>;

/** How one viewer can reach a provider: signed-in accounts pass their BYOK state. */
type Reach = (
  p: Catalog['router']['providers'][number],
  platform: boolean,
) => {
  yourKey: string | null;
  usable: boolean;
};

/** The catalogue as the dashboard shows it, for one viewer (see Reach). */
function catalogView(catalog: Catalog, reach: Reach) {
  const { models, routes, providers, aliases } = catalog.router;
  const providerById = new Map(providers.map((p) => [p.id, p]));

  const data = models
    .filter((m) => m.active)
    .map((m) => {
      const modelRoutes = routes
        .filter((r) => r.modelId === m.id && r.active)
        .flatMap((r) => {
          const p = providerById.get(r.providerId);
          const info = catalog.providers.get(r.providerId);
          if (p?.status !== 'active' || !info) return [];
          /** Nacre can serve it with its own key (and bill credits). */
          const platform = Boolean(info.platformKey && (p.resaleAllowed || p.kind === 'miner'));
          return [
            {
              ...providerLabel({ id: p.id, kind: p.kind, slug: p.slug, name: info.name }),
              platform,
              ...reach(p, platform),
            },
          ];
        });
      // Miner endpoints are listed once, as the anonymous compute network.
      const miners = modelRoutes.filter((r) => r.name === MINER_NETWORK_NAME);
      const routesShown = [
        ...modelRoutes.filter((r) => r.name !== MINER_NETWORK_NAME),
        ...(miners.length > 0
          ? [
              {
                slug: 'nacre-compute-network',
                name: MINER_NETWORK_NAME,
                platform: true,
                yourKey: null,
                usable: miners.some((r) => r.usable),
              },
            ]
          : []),
      ];
      if (routesShown.length === 0) return null;
      const price = catalog.prices.get(m.id);
      const meta = catalog.modelMeta.get(m.id);
      return {
        id: m.slug,
        displayName: meta?.displayName ?? m.slug,
        vendor: meta?.vendor ?? 'unknown',
        contextLength: m.contextLength,
        maxOutputTokens: m.maxOutputTokens,
        // Integer micro-dollars per 1M tokens, as strings.
        inputPriceMicrosPer1M: (price?.inMicrosPer1M ?? 0n).toString(),
        outputPriceMicrosPer1M: (price?.outMicrosPer1M ?? 0n).toString(),
        capabilities: {
          tools: m.supportsTools,
          vision: m.supportsVision,
          jsonMode: m.supportsJsonMode,
        },
        byokOnly: !routesShown.some((r) => r.platform),
        availableToYou: routesShown.some((r) => r.usable),
        providers: routesShown,
      };
    })
    .filter((m) => m !== null);

  const slugById = new Map(models.map((m) => [m.id, m.slug]));
  const listed = new Set(data.map((m) => m.id));
  return {
    data,
    aliases: aliases
      .map((a) => ({
        id: a.alias,
        models: a.modelIds.flatMap((id) => {
          const slug = slugById.get(id);
          return slug && listed.has(slug) ? [slug] : [];
        }),
      }))
      .filter((a) => a.models.length > 0),
  };
}

export function modelsRoutes(app: FastifyInstance, deps: ModelsDeps): void {
  app.get(
    '/api/catalog',
    { preHandler: [deps.guards.requireUser, deps.guards.requireMfa] },
    async (req) => {
      const { account } = await ensureUserAndAccount(deps.db, authOf(req));
      const [catalog, state] = await Promise.all([
        deps.catalog.get(),
        loadRoutingState(deps.db, account.id),
      ]);
      return catalogView(catalog, (p) => {
        const credential = credentialFor(catalog, state, p);
        const own = state.credentials.get(p.id);
        return {
          yourKey: own ? own.status : null,
          usable: credential === 'byok' || credential === 'platform',
        };
      });
    },
  );

  /**
   * The same catalogue for visitors who are not signed in: list prices and what Erica CFO
   * Labs serves with its own keys (what a new account with credits can use). Nothing about
   * any account.
   */
  app.get('/api/catalog/public', async () =>
    catalogView(await deps.catalog.get(), (_p, platform) => ({ yourKey: null, usable: platform })),
  );
}
