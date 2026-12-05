import type { CatalogProvider, CredentialSource } from '@nacre/router';
import type { FastifyRequest } from 'fastify';
import type { ByokPolicy, Plan } from '../../generated/prisma/client.js';
import { byokKeyContext, decryptSecret, platformKeyContext } from '../../lib/crypto/envelope.js';
import type { Db } from '../../lib/db.js';
import type { Notifier } from '../../lib/notify.js';
import type { LoadedCatalog } from '../inference/catalog.js';

export interface StoredCredential {
  id: string;
  providerId: string;
  status: 'valid' | 'invalid';
  last4: string;
  ciphertext: Buffer;
  wrappedDataKey: Buffer;
}

/** Everything about an account that decides which credential a request uses. */
export interface AccountRoutingState {
  accountId: string;
  policy: ByokPolicy;
  allowPlatformFallback: boolean;
  allowModelFallback: boolean;
  plan: Plan;
  /** How far below zero the balance may go (micro-dollars; default 0). */
  creditLimitMicros: bigint;
  credentials: Map<string, StoredCredential>;
}

export const DEFAULT_SETTINGS = {
  byokPolicy: 'byok_first' as ByokPolicy,
  allowPlatformFallback: false,
  allowModelFallback: false,
  logPrompts: false,
  plan: 'free' as Plan,
};

export async function loadRoutingState(db: Db, accountId: string): Promise<AccountRoutingState> {
  const [settings, credentials, account] = await Promise.all([
    db.accountSettings.findUnique({ where: { accountId } }),
    db.providerCredential.findMany({ where: { accountId } }),
    db.account.findUnique({ where: { id: accountId }, select: { creditLimitMicros: true } }),
  ]);
  const s = settings ?? DEFAULT_SETTINGS;
  return {
    accountId,
    policy: s.byokPolicy,
    allowPlatformFallback: s.allowPlatformFallback,
    allowModelFallback: s.allowModelFallback,
    plan: s.plan,
    creditLimitMicros: account?.creditLimitMicros ?? 0n,
    credentials: new Map(
      credentials.map((c) => [
        c.providerId,
        {
          id: c.id,
          providerId: c.providerId,
          status: c.status,
          last4: c.last4,
          ciphertext: Buffer.from(c.keyCiphertext),
          wrappedDataKey: Buffer.from(c.wrappedDataKey),
        },
      ]),
    ),
  };
}

/**
 * Which credential this account may use for a provider (ARCHITECTURE "BYOK"):
 * - platform_only: platform key, only if the founder allowed resale and a key is set.
 * - byok_only:     the account's own key, never the platform key.
 * - byok_first:    the account's key if it has one, otherwise the platform key.
 * A rejected account key is reported as 'byok_invalid' so the router won't quietly route
 * the request onto platform billing instead.
 */
export function credentialFor(
  catalog: LoadedCatalog,
  state: AccountRoutingState | null,
  provider: CatalogProvider,
): CredentialSource | 'byok_invalid' | null {
  if (provider.kind === 'miner') {
    // Miners are paid from credits with Nacre's endpoint key; they never take the account's
    // own keys, and a byok_only account never uses them.
    const hasKey = catalog.providers.get(provider.id)?.platformKey != null;
    return hasKey && state?.policy !== 'byok_only' ? 'platform' : null;
  }
  const platform =
    catalog.providers.get(provider.id)?.platformKey && provider.resaleAllowed ? 'platform' : null;
  if (!state || state.policy === 'platform_only') return platform;
  const own = state.credentials.get(provider.id);
  if (own) return own.status === 'valid' ? 'byok' : 'byok_invalid';
  return state.policy === 'byok_only' ? null : platform;
}

/** Decrypt the key for one upstream call. The plaintext is never cached or logged. */
export function resolveApiKey(
  catalog: LoadedCatalog,
  state: AccountRoutingState | null,
  providerId: string,
  source: CredentialSource,
  masterKey: Buffer,
): string {
  if (source === 'byok') {
    const own = state?.credentials.get(providerId);
    if (!state || !own) throw new Error(`No BYOK key for provider ${providerId}`);
    return decryptSecret(own, masterKey, byokKeyContext(state.accountId, providerId));
  }
  const info = catalog.providers.get(providerId);
  if (!info?.platformKey) throw new Error(`No platform key for provider ${providerId}`);
  return decryptSecret(info.platformKey, masterKey, platformKeyContext(providerId));
}

/**
 * An upstream rejected the account's own key: mark it invalid (so later requests fail fast
 * with a clear message), audit it and tell the owner. Idempotent.
 */
export async function markCredentialInvalid(
  deps: { db: Db; notifier: Notifier },
  req: FastifyRequest,
  state: AccountRoutingState,
  providerId: string,
  providerName: string,
): Promise<void> {
  const own = state.credentials.get(providerId);
  if (!own || own.status === 'invalid') return;
  own.status = 'invalid';
  const { count } = await deps.db.providerCredential.updateMany({
    where: { id: own.id, status: 'valid' },
    data: {
      status: 'invalid',
      lastCheckedAt: new Date(),
      lastError: `${providerName} rejected this key.`,
    },
  });
  if (count === 0) return; // another request already did it
  await deps.db.auditLog.create({
    data: {
      action: 'provider_key.invalidated',
      accountId: state.accountId,
      target: own.id,
      meta: { providerId, last4: own.last4, reason: 'upstream_auth_failed' },
      ip: req.ip,
    },
  });
  const account = await deps.db.account.findUnique({
    where: { id: state.accountId },
    select: { owner: { select: { email: true } } },
  });
  if (account) {
    await deps.notifier.providerKeyInvalid({
      email: account.owner.email,
      accountId: state.accountId,
      credentialId: own.id,
      providerName,
      last4: own.last4,
    });
  }
}
