import { getAdapter } from '@nacre/providers';
import { UpstreamError } from '@nacre/providers';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import { audit } from '../../lib/audit.js';
import { byokKeyContext, decryptSecret, encryptSecret, last4 } from '../../lib/crypto/envelope.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import type { CatalogCache, ProviderInfo } from '../inference/catalog.js';
import { DEFAULT_SETTINGS } from './state.js';

export interface ByokDeps {
  db: Db;
  guards: AuthGuards;
  catalog: CatalogCache;
  masterKey: Buffer;
}

const keyBody = z.object({
  apiKey: z
    .string()
    .trim()
    .min(8, 'That does not look like an API key')
    .max(512, 'That does not look like an API key')
    .regex(/^\S+$/, 'API keys cannot contain spaces'),
});
const slugParams = z.object({ providerSlug: z.string().min(1).max(64) });
const settingsBody = z
  .object({
    byokPolicy: z.enum(['byok_first', 'byok_only', 'platform_only']).optional(),
    allowPlatformFallback: z.boolean().optional(),
    allowModelFallback: z.boolean().optional(),
  })
  .strict();

const TEST_TIMEOUT_MS = 10_000;

/**
 * Check a key with the provider's cheapest authenticated call (list models).
 * Note: some providers serve their model list without auth (e.g. OpenRouter); for those a
 * bad key is only caught on first use, when it is marked invalid.
 */
async function testKey(
  info: ProviderInfo,
  apiKey: string,
): Promise<{ ok: true } | { ok: false; rejected: boolean }> {
  const adapter = getAdapter(info.adapter);
  if (!adapter?.listModels) return { ok: true };
  try {
    await adapter.listModels({
      baseUrl: info.baseUrl,
      apiKey,
      upstreamModelName: '',
      extraHeaders: info.extraHeaders,
      firstTokenTimeoutMs: TEST_TIMEOUT_MS,
    });
    return { ok: true };
  } catch (e) {
    const rejected = e instanceof UpstreamError && e.error.code === 'upstream_auth_failed';
    return { ok: false, rejected };
  }
}

function publicCredential(c: {
  id: string;
  last4: string;
  status: string;
  lastCheckedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  provider: { slug: string; name: string };
}) {
  // Only the last 4 characters ever leave the server (CLAUDE.md rule 10).
  return {
    id: c.id,
    provider: { slug: c.provider.slug, name: c.provider.name },
    last4: c.last4,
    status: c.status,
    lastCheckedAt: c.lastCheckedAt,
    lastError: c.lastError,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export function byokRoutes(app: FastifyInstance, deps: ByokDeps): void {
  const preHandler = [deps.guards.requireUser, deps.guards.requireMfa];
  const select = {
    id: true,
    last4: true,
    status: true,
    lastCheckedAt: true,
    lastError: true,
    createdAt: true,
    updatedAt: true,
    provider: { select: { slug: true, name: true } },
  } as const;

  async function providerBySlug(slug: string): Promise<ProviderInfo> {
    const catalog = await deps.catalog.get();
    const routerProvider = catalog.router.providers.find((p) => p.slug === slug);
    const info = routerProvider ? catalog.providers.get(routerProvider.id) : undefined;
    if (
      !routerProvider ||
      !info ||
      routerProvider.kind !== 'platform' ||
      routerProvider.status !== 'active'
    ) {
      throw new AppError(404, 'not_found_error', 'Unknown provider', {
        param: 'providerSlug',
        code: 'provider_not_found',
      });
    }
    return info;
  }

  async function accountOf(req: FastifyRequest) {
    return (await ensureUserAndAccount(deps.db, authOf(req))).account;
  }

  // Providers that accept a developer's own key, and which of them we can also resell.
  app.get('/api/providers', { preHandler }, async () => {
    const catalog = await deps.catalog.get();
    const data = catalog.router.providers
      .filter((p) => p.kind === 'platform' && p.status === 'active')
      .map((p) => ({
        slug: p.slug,
        name: catalog.providers.get(p.id)?.name ?? p.slug,
        resaleAllowed: p.resaleAllowed,
      }));
    return { data };
  });

  app.get('/api/provider-keys', { preHandler }, async (req) => {
    const account = await accountOf(req);
    const rows = await deps.db.providerCredential.findMany({
      where: { accountId: account.id },
      select,
      orderBy: { createdAt: 'asc' },
    });
    return { data: rows.map(publicCredential) };
  });

  // Add or rotate: the key is tested with the provider before it is saved.
  app.put('/api/provider-keys/:providerSlug', { preHandler }, async (req, reply) => {
    const { providerSlug } = slugParams.parse(req.params);
    const { apiKey } = keyBody.parse(req.body);
    const account = await accountOf(req);
    const info = await providerBySlug(providerSlug);

    const check = await testKey(info, apiKey);
    if (!check.ok) {
      throw check.rejected
        ? new AppError(400, 'invalid_request_error', `${info.name} rejected this API key.`, {
            code: 'provider_key_rejected',
            param: 'apiKey',
          })
        : new AppError(
            502,
            'upstream_error',
            `Couldn't reach ${info.name} to verify the key. Please try again.`,
            { code: 'provider_key_unverified' },
          );
    }

    const enc = encryptSecret(apiKey, deps.masterKey, byokKeyContext(account.id, info.id));
    const data = {
      keyCiphertext: new Uint8Array(enc.ciphertext),
      wrappedDataKey: new Uint8Array(enc.wrappedDataKey),
      last4: last4(apiKey),
      status: 'valid' as const,
      lastCheckedAt: new Date(),
      lastError: null,
    };
    const existing = await deps.db.providerCredential.findUnique({
      where: { accountId_providerId: { accountId: account.id, providerId: info.id } },
      select: { id: true },
    });
    const row = await deps.db.$transaction(async (tx) => {
      const saved = await tx.providerCredential.upsert({
        where: { accountId_providerId: { accountId: account.id, providerId: info.id } },
        create: {
          ...data,
          accountId: account.id,
          providerId: info.id,
          createdByUserId: authOf(req).userId,
        },
        update: data,
        select,
      });
      await audit(tx, req, {
        action: existing ? 'provider_key.rotate' : 'provider_key.create',
        accountId: account.id,
        target: saved.id,
        meta: { provider: info.slug, last4: saved.last4 },
      });
      return saved;
    });
    return reply.status(existing ? 200 : 201).send({ data: publicCredential(row) });
  });

  // Re-test a saved key (e.g. after fixing it at the provider).
  app.post('/api/provider-keys/:providerSlug/test', { preHandler }, async (req) => {
    const { providerSlug } = slugParams.parse(req.params);
    const account = await accountOf(req);
    const info = await providerBySlug(providerSlug);
    const row = await deps.db.providerCredential.findUnique({
      where: { accountId_providerId: { accountId: account.id, providerId: info.id } },
    });
    if (!row)
      throw new AppError(404, 'not_found_error', 'No key saved for this provider', {
        code: 'provider_key_not_found',
      });

    const apiKey = decryptSecret(
      {
        ciphertext: Buffer.from(row.keyCiphertext),
        wrappedDataKey: Buffer.from(row.wrappedDataKey),
      },
      deps.masterKey,
      byokKeyContext(account.id, info.id),
    );
    const check = await testKey(info, apiKey);
    if (!check.ok && !check.rejected) {
      throw new AppError(
        502,
        'upstream_error',
        `Couldn't reach ${info.name} to verify the key. Please try again.`,
        { code: 'provider_key_unverified' },
      );
    }
    const updated = await deps.db.providerCredential.update({
      where: { id: row.id },
      data: {
        status: check.ok ? 'valid' : 'invalid',
        lastCheckedAt: new Date(),
        lastError: check.ok ? null : `${info.name} rejected this key.`,
      },
      select,
    });
    return { data: publicCredential(updated) };
  });

  app.delete('/api/provider-keys/:providerSlug', { preHandler }, async (req) => {
    const { providerSlug } = slugParams.parse(req.params);
    const account = await accountOf(req);
    const info = await providerBySlug(providerSlug);
    const row = await deps.db.providerCredential.findUnique({
      where: { accountId_providerId: { accountId: account.id, providerId: info.id } },
      select: { id: true, last4: true },
    });
    if (!row)
      throw new AppError(404, 'not_found_error', 'No key saved for this provider', {
        code: 'provider_key_not_found',
      });
    await deps.db.$transaction(async (tx) => {
      await tx.providerCredential.delete({ where: { id: row.id } });
      await audit(tx, req, {
        action: 'provider_key.delete',
        accountId: account.id,
        target: row.id,
        meta: { provider: info.slug, last4: row.last4 },
      });
    });
    return { deleted: true };
  });

  app.get('/api/settings/routing', { preHandler }, async (req) => {
    const account = await accountOf(req);
    const s =
      (await deps.db.accountSettings.findUnique({ where: { accountId: account.id } })) ??
      DEFAULT_SETTINGS;
    return {
      data: {
        byokPolicy: s.byokPolicy,
        allowPlatformFallback: s.allowPlatformFallback,
        allowModelFallback: s.allowModelFallback,
        plan: s.plan,
      },
    };
  });

  app.patch('/api/settings/routing', { preHandler }, async (req) => {
    const patch = settingsBody.parse(req.body);
    const account = await accountOf(req);
    const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const s = await deps.db.$transaction(async (tx) => {
      const saved = await tx.accountSettings.upsert({
        where: { accountId: account.id },
        create: { accountId: account.id, ...changes },
        update: changes,
      });
      await audit(tx, req, {
        action: 'settings.routing.update',
        accountId: account.id,
        meta: changes,
      });
      return saved;
    });
    return {
      data: {
        byokPolicy: s.byokPolicy,
        allowPlatformFallback: s.allowPlatformFallback,
        allowModelFallback: s.allowModelFallback,
        plan: s.plan,
      },
    };
  });
}
