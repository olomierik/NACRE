import type { WalletSchema, WalletStorage } from '@nacre/wallet-app';

/**
 * Local wallet storage in IndexedDB (never localStorage, never the server). Holds the
 * encrypted vault and non-secret settings (address book, send limit, recent recipients).
 */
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

export const walletStorage: WalletStorage = {
  async get<K extends keyof WalletSchema>(key: K): Promise<WalletSchema[K] | null> {
    const v = await run<WalletSchema[K] | undefined>(
      'readonly',
      (s) => s.get(key) as IDBRequest<WalletSchema[K] | undefined>,
    );
    return v ?? null;
  },
  async set<K extends keyof WalletSchema>(key: K, value: WalletSchema[K]): Promise<void> {
    await run('readwrite', (s) => s.put(value, key));
  },
  /** Removes the wallet from this device. */
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.clear());
  },
};
