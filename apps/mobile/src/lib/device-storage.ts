import {
  isVaultRecord,
  type AddressBookEntry,
  type WalletMeta,
  type WalletSchema,
  type WalletStorage,
} from '@nacre/wallet-app';

/**
 * Wallet storage on the phone (docs/WALLET.md, Phase 4):
 * - the encrypted vault in the Keychain (iOS) / Keystore-backed storage (Android) through
 *   expo-secure-store, readable only while the device is unlocked and never migrated to
 *   another device or backup;
 * - non-secret settings (address book, send limit, recent recipients) as a JSON file in the
 *   app's private documents folder, because some iOS versions reject secure-store values
 *   over ~2 KB (expo-secure-store 58.0.3 docs) and the address book can outgrow that.
 * Nothing here is sent anywhere.
 */
export const VAULT_ITEM = 'nacre.vault.v1';

/** The subset of expo-secure-store used here (injected so the logic is testable). */
export interface SecureItems {
  getItemAsync(key: string, options?: object): Promise<string | null>;
  setItemAsync(key: string, value: string, options?: object): Promise<void>;
  deleteItemAsync(key: string, options?: object): Promise<void>;
}

/** The subset of an expo-file-system File used here. */
export interface TextFile {
  readonly exists: boolean;
  text(): Promise<string>;
  write(content: string): void | Promise<void>;
  delete(): void;
}

export interface DeviceStorageOptions {
  secure: SecureItems;
  metaFile: TextFile;
  /** expo-secure-store options for the vault item (keychainAccessible). */
  vaultOptions: object;
}

function isMeta(v: unknown): v is WalletMeta {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.network === 'string' &&
    Array.isArray(m.addressBook) &&
    m.addressBook.every(
      (e: unknown) =>
        !!e &&
        typeof (e as AddressBookEntry).address === 'string' &&
        typeof (e as AddressBookEntry).label === 'string',
    ) &&
    (m.largeSendLimitGrains === null || typeof m.largeSendLimitGrains === 'string') &&
    Array.isArray(m.recentRecipients) &&
    m.recentRecipients.every((a: unknown) => typeof a === 'string')
  );
}

export function createDeviceStorage(opts: DeviceStorageOptions): WalletStorage {
  const { secure, metaFile, vaultOptions } = opts;

  async function readVault(): Promise<WalletSchema['vault'] | null> {
    const raw = await secure.getItemAsync(VAULT_ITEM, vaultOptions);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isVaultRecord(parsed)) throw new Error('The wallet on this device could not be read.');
    return parsed;
  }

  async function readMeta(): Promise<WalletMeta | null> {
    if (!metaFile.exists) return null;
    try {
      const parsed: unknown = JSON.parse(await metaFile.text());
      return isMeta(parsed) ? parsed : null;
    } catch {
      return null; // settings are rebuilt from defaults; the vault is untouched
    }
  }

  return {
    async get<K extends keyof WalletSchema>(key: K): Promise<WalletSchema[K] | null> {
      return (key === 'vault' ? await readVault() : await readMeta()) as WalletSchema[K] | null;
    },
    async set<K extends keyof WalletSchema>(key: K, value: WalletSchema[K]): Promise<void> {
      if (key === 'vault')
        await secure.setItemAsync(VAULT_ITEM, JSON.stringify(value), vaultOptions);
      else await metaFile.write(JSON.stringify(value));
    },
    async clear(): Promise<void> {
      await secure.deleteItemAsync(VAULT_ITEM, vaultOptions);
      if (metaFile.exists) metaFile.delete();
    },
  };
}
