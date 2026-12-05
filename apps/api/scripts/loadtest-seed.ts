// Seeds a load-test database: a resellable mock provider, the `load/echo` model, and a funded
// account with an API key. Prints the key. Never point this at a real database.
import { encryptSecret, platformKeyContext } from '../src/lib/crypto/envelope.js';
import { encodeMasterKey } from '../src/lib/crypto/master-key.js';
import { generateApiKey } from '../src/lib/api-keys.js';
import { createDb } from '../src/lib/db.js';

const url = process.env.DATABASE_URL ?? '';
if (!/_load(\?|$)/.test(url))
  throw new Error('Refusing: DATABASE_URL must point at a *_load database');
const upstream = process.env.UPSTREAM_URL ?? 'http://127.0.0.1:18080';
const db = createDb(url);
const master = encodeMasterKey(process.env.NACRE_MASTER_KEY ?? '');

const provider = await db.provider.upsert({
  where: { slug: 'loadmock' },
  create: {
    slug: 'loadmock',
    name: 'Load mock',
    adapter: 'openai_compat',
    baseUrl: `${upstream}/v1`,
    resaleAllowed: true,
  },
  update: { baseUrl: `${upstream}/v1`, resaleAllowed: true, status: 'active' },
});
const enc = encryptSecret('sk-loadtest-not-real', master, platformKeyContext(provider.id));
await db.provider.update({
  where: { id: provider.id },
  data: {
    platformKeyCiphertext: new Uint8Array(enc.ciphertext),
    platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
    platformKeyLast4: 'real',
  },
});
const model = await db.model.upsert({
  where: { slug: 'load/echo' },
  create: {
    slug: 'load/echo',
    displayName: 'Load echo',
    vendor: 'load',
    contextLength: 32_000,
    maxOutputTokens: 1_024,
    inputPriceMicrosPer1M: 100_000n,
    outputPriceMicrosPer1M: 200_000n,
    active: true,
  },
  update: { active: true },
});
await db.providerModel.upsert({
  where: { providerId_modelId: { providerId: provider.id, modelId: model.id } },
  create: {
    providerId: provider.id,
    modelId: model.id,
    upstreamModelName: 'mock',
    costInMicrosPer1M: 50_000n,
    costOutMicrosPer1M: 100_000n,
  },
  update: { active: true },
});

const id = crypto.randomUUID();
await db.user.create({ data: { id, email: `load-${id.slice(0, 8)}@example.com` } });
await db.account.create({ data: { id, ownerUserId: id, name: 'Load test' } });
await db.ledgerEntry.create({
  data: {
    idempotencyKey: `load-credit:${id}`,
    accountId: id,
    type: 'adjustment',
    amountMicros: 1_000_000_000_000n,
  },
});
const k = generateApiKey();
await db.apiKey.create({
  data: { accountId: id, createdByUserId: id, name: 'load', prefix: k.prefix, hash: k.hash },
});
process.stdout.write(k.secret);
await db.$disconnect();
