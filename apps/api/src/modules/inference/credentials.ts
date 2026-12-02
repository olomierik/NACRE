import type { CatalogProvider, CredentialSource } from '@nacre/router';
import { decryptSecret, platformKeyContext } from '../../lib/crypto/envelope.js';
import type { LoadedCatalog } from './catalog.js';

/**
 * Which credential a request may use for a provider. M3: platform keys only, and only
 * where the founder has allowed resale. BYOK (M3c) slots in here.
 */
export function credentialFor(
  catalog: LoadedCatalog,
  provider: CatalogProvider,
): CredentialSource | null {
  const info = catalog.providers.get(provider.id);
  if (info?.platformKey && provider.resaleAllowed) return 'platform';
  return null;
}

/** Decrypt the key for one upstream call. The plaintext is never cached or logged. */
export function resolveApiKey(
  catalog: LoadedCatalog,
  providerId: string,
  masterKey: Buffer,
): string {
  const info = catalog.providers.get(providerId);
  if (!info?.platformKey) throw new Error(`No platform key for provider ${providerId}`);
  return decryptSecret(info.platformKey, masterKey, platformKeyContext(providerId));
}
