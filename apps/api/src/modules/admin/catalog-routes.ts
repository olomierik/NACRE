import { microsToUsd, parseUsdToMicros } from '@nacre/shared';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../../lib/audit.js';
import { encryptSecret, last4, platformKeyContext } from '../../lib/crypto/envelope.js';
import type { Db } from '../../lib/db.js';
import { definedOnly } from '../../lib/defined.js';
import { AppError } from '../../lib/errors.js';
import type { CatalogCache } from '../inference/catalog.js';

export interface AdminCatalogDeps {
  env: Env;
  db: Db;
  catalog: CatalogCache;
  masterKey: Buffer;
  preHandler: preHandlerAsyncHookHandler[];
}

/** Admin-entered prices are USD decimal strings ("0.28" per 1M tokens), stored exactly. */
const usd = z
  .string()
  .trim()
  .refine((s) => parseUsdToMicros(s) !== null, 'Enter a dollar amount like 0.28 (max 6 decimals)')
  .transform((s) => parseUsdToMicros(s) ?? 0n);

const slugParam = z.object({ slug: z.string().min(1).max(64) });
const idParam = z.object({ id: z.uuid() });

const notFound = (what: string) =>
  new AppError(404, 'not_found_error', `${what} not found`, { code: 'not_found' });

function uniqueViolation(e: unknown, message: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    throw new AppError(409, 'invalid_request_error', message, { code: 'already_exists' });
  }
  throw e;
}

/**
 * Catalogue management (CLAUDE.md rule 11: model names and prices live in the database and
 * are managed here). Every change is audit-logged and applied to the gateway immediately.
 */
export function adminCatalogRoutes(app: FastifyInstance, deps: AdminCatalogDeps): void {
  const { db } = deps;
  const opts = { preHandler: deps.preHandler };
  // Production providers must be HTTPS; local mocks may use http in development/test.
  const baseUrl = z
    .url()
    .refine(
      (u) => u.startsWith('https://') || deps.env.NODE_ENV !== 'production',
      'Provider URLs must use https',
    );
  const changed = () => {
    deps.catalog.invalidate();
  };

  // ---- Providers ----------------------------------------------------------------------
  app.get('/api/admin/providers', opts, async () => {
    // Miner endpoints are managed on the Miners page.
    const rows = await db.provider.findMany({
      where: { kind: 'platform' },
      orderBy: { slug: 'asc' },
      include: { _count: { select: { routes: true } } },
    });
    return {
      data: rows.map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
        adapter: p.adapter,
        kind: p.kind,
        baseUrl: p.baseUrl,
        status: p.status,
        resaleAllowed: p.resaleAllowed,
        // Only the last 4 characters of a platform key ever leave the server.
        platformKeyLast4: p.platformKeyLast4,
        firstTokenTimeoutMs: p.firstTokenTimeoutMs,
        unsupportedParams: p.unsupportedParams,
        routes: p._count.routes,
        createdAt: p.createdAt,
      })),
    };
  });

  const providerFields = {
    name: z.string().trim().min(1).max(80),
    baseUrl,
    status: z.enum(['active', 'paused', 'suspended']),
    resaleAllowed: z.boolean(),
    firstTokenTimeoutMs: z.number().int().min(1_000).max(120_000),
    unsupportedParams: z.array(z.string().regex(/^[a-z_]+$/)).max(30),
  };

  app.post('/api/admin/providers', opts, async (req, reply) => {
    const body = z
      .object({
        slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Use lowercase letters, digits and -'),
        adapter: z.enum(['openai_compat', 'anthropic', 'gemini']),
        name: providerFields.name,
        baseUrl,
        resaleAllowed: z.boolean().default(false),
      })
      .strict()
      .parse(req.body);
    const p = await db.provider
      .create({ data: body })
      .catch((e: unknown) => uniqueViolation(e, `A provider "${body.slug}" already exists.`));
    await audit(db, req, {
      action: 'admin.provider.create',
      target: p.id,
      meta: { slug: p.slug, adapter: p.adapter, resaleAllowed: p.resaleAllowed },
    });
    changed();
    return reply.status(201).send({ data: { id: p.id, slug: p.slug } });
  });

  app.patch('/api/admin/providers/:slug', opts, async (req) => {
    const { slug } = slugParam.parse(req.params);
    const body = z.object(providerFields).partial().strict().parse(req.body);
    const before = await db.provider.findUnique({ where: { slug } });
    if (!before) throw notFound('Provider');
    const p = await db.provider.update({ where: { slug }, data: definedOnly(body) });
    await audit(db, req, {
      action: 'admin.provider.update',
      target: p.id,
      meta: { slug, changes: JSON.parse(JSON.stringify(body)) as Prisma.InputJsonObject },
    });
    changed();
    return { data: { slug: p.slug } };
  });

  app.put('/api/admin/providers/:slug/key', opts, async (req) => {
    const { slug } = slugParam.parse(req.params);
    const { apiKey } = z
      .object({
        apiKey: z
          .string()
          .trim()
          .min(8, 'That does not look like an API key')
          .max(512)
          .regex(/^\S+$/, 'API keys cannot contain spaces'),
      })
      .strict()
      .parse(req.body);
    const p = await db.provider.findUnique({ where: { slug } });
    if (!p) throw notFound('Provider');
    const enc = encryptSecret(apiKey, deps.masterKey, platformKeyContext(p.id));
    await db.provider.update({
      where: { id: p.id },
      data: {
        platformKeyCiphertext: new Uint8Array(enc.ciphertext),
        platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
        platformKeyLast4: last4(apiKey),
      },
    });
    await audit(db, req, {
      action: 'admin.provider.set_platform_key',
      target: p.id,
      meta: { slug, last4: last4(apiKey) },
    });
    changed();
    return { data: { slug, platformKeyLast4: last4(apiKey) } };
  });

  app.delete('/api/admin/providers/:slug/key', opts, async (req) => {
    const { slug } = slugParam.parse(req.params);
    const p = await db.provider.findUnique({ where: { slug } });
    if (!p) throw notFound('Provider');
    await db.provider.update({
      where: { id: p.id },
      data: { platformKeyCiphertext: null, platformKeyWrappedKey: null, platformKeyLast4: null },
    });
    await audit(db, req, {
      action: 'admin.provider.clear_platform_key',
      target: p.id,
      meta: { slug },
    });
    changed();
    return { data: { slug, platformKeyLast4: null } };
  });

  // ---- Models, routes and aliases ---------------------------------------------------------
  app.get('/api/admin/models', opts, async () => {
    const [models, aliases] = await Promise.all([
      db.model.findMany({
        orderBy: { slug: 'asc' },
        include: { routes: { include: { provider: { select: { slug: true, name: true } } } } },
      }),
      db.modelAlias.findMany({ orderBy: { alias: 'asc' } }),
    ]);
    const slugById = new Map(models.map((m) => [m.id, m.slug]));
    return {
      data: models.map((m) => ({
        id: m.id,
        slug: m.slug,
        displayName: m.displayName,
        vendor: m.vendor,
        family: m.family,
        contextLength: m.contextLength,
        maxOutputTokens: m.maxOutputTokens,
        inputPricePer1M: microsToUsd(m.inputPriceMicrosPer1M),
        outputPricePer1M: microsToUsd(m.outputPriceMicrosPer1M),
        supportsTools: m.supportsTools,
        supportsVision: m.supportsVision,
        supportsJsonMode: m.supportsJsonMode,
        active: m.active,
        minerModelName: m.minerModelName,
        routes: m.routes
          .sort((a, b) => a.provider.slug.localeCompare(b.provider.slug))
          .map((r) => ({
            providerSlug: r.provider.slug,
            providerName: r.provider.name,
            upstreamModelName: r.upstreamModelName,
            costInPer1M: microsToUsd(r.costInMicrosPer1M),
            costOutPer1M: microsToUsd(r.costOutMicrosPer1M),
            active: r.active,
            // Selling below cost on this route (our list price < what the provider charges).
            belowCost:
              m.inputPriceMicrosPer1M < r.costInMicrosPer1M ||
              m.outputPriceMicrosPer1M < r.costOutMicrosPer1M,
          })),
      })),
      aliases: aliases.map((a) => ({
        alias: a.alias,
        description: a.description,
        models: a.modelIds.map((id) => slugById.get(id) ?? id),
      })),
    };
  });

  const modelFields = {
    displayName: z.string().trim().min(1).max(120),
    vendor: z.string().trim().min(1).max(60),
    family: z.string().trim().max(60).nullable(),
    contextLength: z.number().int().min(1).max(100_000_000),
    maxOutputTokens: z.number().int().min(1).max(10_000_000),
    inputPricePer1M: usd,
    outputPricePer1M: usd,
    supportsTools: z.boolean(),
    supportsVision: z.boolean(),
    supportsJsonMode: z.boolean(),
    active: z.boolean(),
    /** Exact id a Pearl vLLM miner reports for this model; null = miners can't serve it. */
    minerModelName: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/, 'Use the exact model id the miner serves')
      .nullable(),
  };
  type ModelBody = z.infer<z.ZodObject<typeof modelFields>>;
  const toModelData = (b: { [K in keyof ModelBody]?: ModelBody[K] | undefined }) => {
    const { inputPricePer1M, outputPricePer1M, ...rest } = definedOnly(b);
    return {
      ...rest,
      ...(inputPricePer1M !== undefined ? { inputPriceMicrosPer1M: inputPricePer1M } : {}),
      ...(outputPricePer1M !== undefined ? { outputPriceMicrosPer1M: outputPricePer1M } : {}),
    };
  };
  const auditable = (body: Record<string, unknown>) =>
    JSON.parse(
      JSON.stringify(body, (_k, v: unknown) => (typeof v === 'bigint' ? microsToUsd(v) : v)),
    ) as Prisma.InputJsonObject;

  app.post('/api/admin/models', opts, async (req, reply) => {
    const body = z
      .object({
        slug: z
          .string()
          .regex(/^[a-z0-9][a-z0-9.-]*\/[a-z0-9][a-z0-9.-]*$/, 'Use vendor/model, lowercase'),
        ...modelFields,
        family: modelFields.family.default(null),
        supportsTools: z.boolean().default(false),
        supportsVision: z.boolean().default(false),
        supportsJsonMode: z.boolean().default(false),
        active: z.boolean().default(false),
        minerModelName: modelFields.minerModelName.default(null),
      })
      .strict()
      .parse(req.body);
    const m = await db.model
      .create({
        data: {
          slug: body.slug,
          displayName: body.displayName,
          vendor: body.vendor,
          family: body.family,
          contextLength: body.contextLength,
          maxOutputTokens: body.maxOutputTokens,
          inputPriceMicrosPer1M: body.inputPricePer1M,
          outputPriceMicrosPer1M: body.outputPricePer1M,
          supportsTools: body.supportsTools,
          supportsVision: body.supportsVision,
          supportsJsonMode: body.supportsJsonMode,
          active: body.active,
          minerModelName: body.minerModelName,
        },
      })
      .catch((e: unknown) => uniqueViolation(e, `A model "${body.slug}" already exists.`));
    await audit(db, req, { action: 'admin.model.create', target: m.id, meta: auditable(body) });
    changed();
    return reply.status(201).send({ data: { id: m.id, slug: m.slug } });
  });

  app.patch('/api/admin/models/:id', opts, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object(modelFields).partial().strict().parse(req.body);
    if (!(await db.model.findUnique({ where: { id }, select: { id: true } }))) {
      throw notFound('Model');
    }
    const m = await db.model.update({ where: { id }, data: toModelData(body) });
    await audit(db, req, {
      action: 'admin.model.update',
      target: id,
      meta: { slug: m.slug, changes: auditable(body) },
    });
    changed();
    return { data: { id, slug: m.slug } };
  });

  app.put('/api/admin/models/:id/routes/:slug', opts, async (req) => {
    const { id, slug } = idParam.extend(slugParam.shape).parse(req.params);
    const body = z
      .object({
        upstreamModelName: z.string().trim().min(1).max(200),
        costInPer1M: usd,
        costOutPer1M: usd,
        active: z.boolean().default(true),
      })
      .strict()
      .parse(req.body);
    const [model, provider] = await Promise.all([
      db.model.findUnique({ where: { id }, select: { id: true, slug: true } }),
      db.provider.findUnique({ where: { slug }, select: { id: true } }),
    ]);
    if (!model) throw notFound('Model');
    if (!provider) throw notFound('Provider');
    const data = {
      upstreamModelName: body.upstreamModelName,
      costInMicrosPer1M: body.costInPer1M,
      costOutMicrosPer1M: body.costOutPer1M,
      active: body.active,
    };
    await db.providerModel.upsert({
      where: { providerId_modelId: { providerId: provider.id, modelId: model.id } },
      create: { providerId: provider.id, modelId: model.id, ...data },
      update: data,
    });
    await audit(db, req, {
      action: 'admin.route.upsert',
      target: model.id,
      meta: { model: model.slug, provider: slug, ...auditable(body) },
    });
    changed();
    return { data: { model: model.slug, provider: slug } };
  });

  app.put('/api/admin/aliases/:alias', opts, async (req) => {
    const { alias } = z
      .object({
        alias: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Use lowercase letters, digits and -'),
      })
      .parse(req.params);
    const body = z
      .object({
        models: z.array(z.string().min(1)).min(1).max(20),
        description: z.string().trim().max(200).nullable().default(null),
      })
      .strict()
      .parse(req.body);
    const found = await db.model.findMany({
      where: { slug: { in: body.models } },
      select: { id: true, slug: true },
    });
    const idBySlug = new Map(found.map((m) => [m.slug, m.id]));
    const missing = body.models.filter((s) => !idBySlug.has(s));
    if (missing.length > 0) {
      throw new AppError(400, 'invalid_request_error', `Unknown models: ${missing.join(', ')}`, {
        param: 'models',
      });
    }
    const modelIds = body.models.map((s) => idBySlug.get(s) ?? '');
    await db.modelAlias.upsert({
      where: { alias },
      create: { alias, modelIds, description: body.description },
      update: { modelIds, description: body.description },
    });
    await audit(db, req, {
      action: 'admin.alias.upsert',
      target: alias,
      meta: { models: body.models },
    });
    changed();
    return { data: { alias, models: body.models } };
  });

  app.delete('/api/admin/aliases/:alias', opts, async (req) => {
    const { alias } = z.object({ alias: z.string().min(1).max(40) }).parse(req.params);
    const { count } = await db.modelAlias.deleteMany({ where: { alias } });
    if (count === 0) throw notFound('Alias');
    await audit(db, req, { action: 'admin.alias.delete', target: alias });
    changed();
    return { data: { alias, deleted: true } };
  });
}
