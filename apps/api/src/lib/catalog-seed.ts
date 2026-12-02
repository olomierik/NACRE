import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client.js';
import type { Db } from './db.js';
import { usdToMicros, withMarkupCeil } from './money.js';

const capabilityOverrides = z
  .object({
    supportsTools: z.boolean().optional(),
    supportsVision: z.boolean().optional(),
    supportsJsonMode: z.boolean().optional(),
  })
  .strict();

export const catalogSeedSchema = z.object({
  retrievedAt: z.string(),
  sources: z.array(z.object({ for: z.string(), url: z.string() })).min(1),
  providers: z.array(
    z.object({
      slug: z.string().min(1),
      name: z.string().min(1),
      adapter: z.enum(['openai_compat', 'anthropic', 'gemini']),
      baseUrl: z.url(),
    }),
  ),
  models: z.array(
    z.object({
      slug: z.string().min(1),
      displayName: z.string().min(1),
      vendor: z.string().min(1),
      family: z.string().optional(),
      markupPercent: z.number().int().min(0),
      contextLength: z.number().int().positive(),
      maxOutputTokens: z.number().int().positive(),
      supportsTools: z.boolean(),
      supportsVision: z.boolean(),
      supportsJsonMode: z.boolean(),
      routes: z
        .array(
          z.object({
            provider: z.string(),
            upstreamModelName: z.string().min(1),
            costInUsdPer1M: z.string(),
            costOutUsdPer1M: z.string(),
            capabilityOverrides: capabilityOverrides.optional(),
          }),
        )
        .min(1),
    }),
  ),
  aliases: z.array(
    z.object({
      alias: z.string().regex(/^auto-[a-z0-9-]+$/),
      description: z.string(),
      models: z.array(z.string()).min(1),
      policy: z.record(z.string(), z.unknown()),
    }),
  ),
});
export type CatalogSeed = z.infer<typeof catalogSeedSchema>;

/**
 * Create catalogue rows that don't exist yet. Existing rows are left untouched, so
 * re-running the seed never overwrites prices, keys or resale flags set by an admin.
 * Providers are always created with resaleAllowed=false and no platform key.
 */
export async function applyCatalogSeed(db: Db, seed: CatalogSeed): Promise<{ created: string[] }> {
  const created: string[] = [];
  const providerIds = new Map<string, string>();

  for (const p of seed.providers) {
    const existing = await db.provider.findUnique({ where: { slug: p.slug } });
    const row =
      existing ??
      (await db.provider.create({
        data: {
          slug: p.slug,
          name: p.name,
          adapter: p.adapter,
          baseUrl: p.baseUrl,
          resaleAllowed: false,
        },
      }));
    if (!existing) created.push(`provider:${p.slug}`);
    providerIds.set(p.slug, row.id);
  }

  const modelIds = new Map<string, string>();
  for (const m of seed.models) {
    const costs = m.routes.map((r) => ({
      inn: usdToMicros(r.costInUsdPer1M),
      out: usdToMicros(r.costOutUsdPer1M),
    }));
    const maxIn = costs.reduce((a, c) => (c.inn > a ? c.inn : a), 0n);
    const maxOut = costs.reduce((a, c) => (c.out > a ? c.out : a), 0n);

    const existing = await db.model.findUnique({ where: { slug: m.slug } });
    const row =
      existing ??
      (await db.model.create({
        data: {
          slug: m.slug,
          displayName: m.displayName,
          vendor: m.vendor,
          family: m.family ?? null,
          contextLength: m.contextLength,
          maxOutputTokens: m.maxOutputTokens,
          inputPriceMicrosPer1M: withMarkupCeil(maxIn, m.markupPercent),
          outputPriceMicrosPer1M: withMarkupCeil(maxOut, m.markupPercent),
          supportsTools: m.supportsTools,
          supportsVision: m.supportsVision,
          supportsJsonMode: m.supportsJsonMode,
        },
      }));
    if (!existing) created.push(`model:${m.slug}`);
    modelIds.set(m.slug, row.id);

    for (const r of m.routes) {
      const providerId = providerIds.get(r.provider);
      if (!providerId) throw new Error(`Seed: unknown provider ${r.provider} for ${m.slug}`);
      const key = { providerId_modelId: { providerId, modelId: row.id } };
      if (await db.providerModel.findUnique({ where: key })) continue;
      await db.providerModel.create({
        data: {
          providerId,
          modelId: row.id,
          upstreamModelName: r.upstreamModelName,
          costInMicrosPer1M: usdToMicros(r.costInUsdPer1M),
          costOutMicrosPer1M: usdToMicros(r.costOutUsdPer1M),
          capabilityOverrides: r.capabilityOverrides ?? {},
        },
      });
      created.push(`route:${r.provider}->${m.slug}`);
    }
  }

  for (const a of seed.aliases) {
    if (await db.modelAlias.findUnique({ where: { alias: a.alias } })) continue;
    const ids = a.models.map((slug) => {
      const id = modelIds.get(slug);
      if (!id) throw new Error(`Seed: alias ${a.alias} references unknown model ${slug}`);
      return id;
    });
    await db.modelAlias.create({
      data: {
        alias: a.alias,
        description: a.description,
        modelIds: ids,
        policy: a.policy as Prisma.InputJsonObject,
      },
    });
    created.push(`alias:${a.alias}`);
  }
  return { created };
}
