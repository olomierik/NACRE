import { encryptSecret, platformKeyContext } from '../src/lib/crypto/envelope.js';
import type { Db } from '../src/lib/db.js';
import { generateApiKey } from '../src/lib/api-keys.js';
import { TEST_MASTER_KEY_B64 } from './helpers.js';

export const PLATFORM_KEYS = { a: 'sk-plat-A-SECRET-aaaaaa', b: 'sk-plat-B-SECRET-bbbbbb' };

/**
 * Test catalogue (placeholder names; real names live in the DB):
 * - test/echo: served by providers a + b (fallback pair)
 * - test/text-only: no vision
 * - test/byok-only: only provider c, which has resale disabled
 * - auto-test alias → [test/text-only, test/echo]
 */
export type TestAdapter = 'openai_compat' | 'anthropic' | 'gemini';

/** Base URL for a mock provider in each wire format (the adapters append their paths). */
export function mockBaseUrl(upstreamUrl: string, slug: string, adapter: TestAdapter): string {
  if (adapter === 'anthropic') return `${upstreamUrl}/${slug}`;
  if (adapter === 'gemini') return `${upstreamUrl}/${slug}/v1beta`;
  return `${upstreamUrl}/${slug}/v1`;
}

export async function seedTestCatalog(
  db: Db,
  upstreamUrl: string,
  adapter: TestAdapter = 'openai_compat',
) {
  const master = Buffer.from(TEST_MASTER_KEY_B64, 'base64');
  const mkProvider = async (slug: string, opts: { key?: string; resale: boolean }) => {
    const p = await db.provider.create({
      data: {
        slug,
        name: slug.toUpperCase(),
        adapter,
        baseUrl: mockBaseUrl(upstreamUrl, slug, adapter),
        resaleAllowed: opts.resale,
        firstTokenTimeoutMs: 300,
        unsupportedParams: slug === 'b' ? ['seed'] : [],
      },
    });
    if (opts.key) {
      const enc = encryptSecret(opts.key, master, platformKeyContext(p.id));
      await db.provider.update({
        where: { id: p.id },
        data: {
          platformKeyCiphertext: new Uint8Array(enc.ciphertext),
          platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
          platformKeyLast4: opts.key.slice(-4),
        },
      });
    }
    return p;
  };
  const a = await mkProvider('a', { key: PLATFORM_KEYS.a, resale: true });
  const b = await mkProvider('b', { key: PLATFORM_KEYS.b, resale: true });
  const c = await mkProvider('c', { resale: false });

  const mkModel = (slug: string, extra: { supportsVision?: boolean } = {}) =>
    db.model.create({
      data: {
        slug,
        displayName: slug,
        vendor: 'test',
        contextLength: 32_000,
        maxOutputTokens: 4_096,
        inputPriceMicrosPer1M: 1_000_000n,
        outputPriceMicrosPer1M: 2_000_000n,
        supportsTools: true,
        supportsVision: extra.supportsVision ?? true,
        supportsJsonMode: true,
      },
    });
  const echo = await mkModel('test/echo');
  const textOnly = await mkModel('test/text-only', { supportsVision: false });
  const byokOnly = await mkModel('test/byok-only');
  await mkModel('test/inactive').then((m) =>
    db.model.update({ where: { id: m.id }, data: { active: false } }),
  );

  const route = (providerId: string, modelId: string, cost: bigint) =>
    db.providerModel.create({
      data: {
        providerId,
        modelId,
        upstreamModelName: `up-${modelId.slice(-4)}`,
        costInMicrosPer1M: cost,
        costOutMicrosPer1M: cost,
      },
    });
  // a is cheaper than b, so a is tried first.
  await route(a.id, echo.id, 500_000n);
  await route(b.id, echo.id, 800_000n);
  await route(a.id, textOnly.id, 500_000n);
  await route(c.id, byokOnly.id, 500_000n);
  await db.modelAlias.create({ data: { alias: 'auto-test', modelIds: [textOnly.id, echo.id] } });

  return { providers: { a, b, c }, models: { echo, textOnly, byokOnly } };
}

/** Starting credit for test accounts (micro-dollars). */
export const TEST_CREDIT_MICROS = 10_000_000n;

/** Create a user + account (with $10 credit by default) + API key; returns the secret. */
export async function createApiKey(
  db: Db,
  userId: string,
  opts: { creditMicros?: bigint } = {},
): Promise<{ secret: string; id: string; hash: string }> {
  await db.user.create({ data: { id: userId, email: `${userId.slice(0, 8)}@example.com` } });
  await db.account.create({ data: { id: userId, ownerUserId: userId, name: 'Personal' } });
  const credit = opts.creditMicros ?? TEST_CREDIT_MICROS;
  if (credit !== 0n) {
    await db.ledgerEntry.create({
      data: {
        idempotencyKey: `test-credit:${userId}`,
        accountId: userId,
        type: 'adjustment',
        amountMicros: credit,
      },
    });
  }
  const k = generateApiKey();
  const row = await db.apiKey.create({
    data: {
      accountId: userId,
      createdByUserId: userId,
      name: 'test',
      prefix: k.prefix,
      hash: k.hash,
    },
  });
  return { secret: k.secret, id: row.id, hash: k.hash };
}
