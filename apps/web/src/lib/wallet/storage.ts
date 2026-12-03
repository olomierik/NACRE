import type { PearlNetwork } from '@nacre/wallet-core';
import type { VaultRecord } from './vault';

/**
 * Local wallet storage in IndexedDB (never localStorage, never the server). Holds the
 * encrypted vault and non-secret settings: next address indices and the address book.
 */
export interface AddressBookEntry {
  address: string;
  label: string;
}

export interface WalletMeta {
  network: PearlNetwork;
  addressBook: AddressBookEntry[];
  /** Optional personal limit for the large-send check, in grains (as a string). */
  largeSendLimitGrains: string | null;
  /** Addresses this wallet has paid, for the address-poisoning check (rule 3). */
  recentRecipients: string[];
}

export function defaultMeta(network: PearlNetwork): WalletMeta {
  return { network, addressBook: [], largeSendLimitGrains: null, recentRecipients: [] };
}

interface Schema {
  vault: VaultRecord;
  meta: WalletMeta;
}

const DB_NAME = 'nacre-wallet';
const STORE = 'kv';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('Could not open wallet storage'));
    };
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => {
        resolve(req.result);
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error('Wallet storage error'));
      };
    });
  } finally {
    db.close();
  }
}

export const walletStorage = {
  async get<K extends keyof Schema>(key: K): Promise<Schema[K] | null> {
    const v = await run<Schema[K] | undefined>(
      'readonly',
      (s) => s.get(key) as IDBRequest<Schema[K] | undefined>,
    );
    return v ?? null;
  },
  async set<K extends keyof Schema>(key: K, value: Schema[K]): Promise<void> {
    await run('readwrite', (s) => s.put(value, key));
  },
  /** Removes the wallet from this device. */
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.clear());
  },
};
