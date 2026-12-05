import {
  WalletAccount,
  type AddressType,
  type Chain,
  type DerivedAddress,
  type PearlNetwork,
  type SignedTransaction,
  type TxPlan,
} from '@nacre/wallet-core';
import { defaultMeta, type WalletStorage } from './meta.js';
import {
  DEFAULT_KDF,
  createVaultWithKey,
  deriveVaultKey,
  openVault,
  openVaultWithKey,
  type KdfOptions,
  type KdfParams,
  type VaultRecord,
} from './vault.js';

/**
 * The unlocked wallet lives in one session object, in memory: never in UI state, storage,
 * URLs, logs or error reports (docs/WALLET.md). UIs read only `status` (subscribe /
 * getStatus). Locking (manual, or after 5 minutes without activity) wipes the keys.
 */
export const AUTO_LOCK_MS = 5 * 60_000;

export type WalletStatus =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'locked'; network: PearlNetwork }
  | { state: 'unlocked'; network: PearlNetwork };

export interface WalletSessionOptions {
  storage: WalletStorage;
  /** KDF for new vaults (WALLET.md: scrypt N=2^17, r=8, p=1). Tests pass a cheap one. */
  kdf?: KdfParams;
  autoLockMs?: number;
}

export interface CreateOptions extends KdfOptions {
  /** Also return the vault key, for keeping behind biometrics (mobile). Caller wipes it. */
  withKey?: boolean;
}

export type WalletSession = ReturnType<typeof createWalletSession>;

export function createWalletSession(opts: WalletSessionOptions) {
  const { storage } = opts;
  const kdf = opts.kdf ?? DEFAULT_KDF;
  const autoLockMs = opts.autoLockMs ?? AUTO_LOCK_MS;
  let status: WalletStatus = { state: 'loading' };
  let account: WalletAccount | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  function set(next: WalletStatus) {
    status = next;
    for (const l of listeners) l();
  }

  function begin(next: WalletAccount, network: PearlNetwork) {
    account?.wipe();
    account = next;
    set({ state: 'unlocked', network });
    session.touch();
  }

  function requireAccount(): WalletAccount {
    if (!account) throw new Error('The wallet is locked.');
    return account;
  }

  async function requireVault(): Promise<VaultRecord> {
    const vault = await storage.get('vault');
    if (!vault) throw new Error('No wallet on this device.');
    return vault;
  }

  const session = {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus(): WalletStatus {
      return status;
    },

    /** Reads the vault from this device to learn whether a wallet exists. */
    async load(): Promise<void> {
      if (status.state === 'unlocked') return;
      const vault = await storage.get('vault');
      set(vault ? { state: 'locked', network: vault.network } : { state: 'none' });
    },

    /** Encrypts and stores a new or imported phrase, then unlocks it. */
    async create(
      mnemonic: string,
      password: string,
      network: PearlNetwork,
      options: CreateOptions = {},
    ): Promise<Uint8Array | null> {
      const unlocked = WalletAccount.fromMnemonic(mnemonic, network); // validates the phrase
      const { record, key } = await createVaultWithKey(mnemonic, password, network, kdf, options);
      try {
        await storage.set('vault', record);
        if (!(await storage.get('meta'))) await storage.set('meta', defaultMeta(network));
      } catch (err) {
        key.fill(0);
        unlocked.wipe();
        throw err;
      }
      begin(unlocked, network);
      if (options.withKey) return key;
      key.fill(0);
      return null;
    },

    async unlock(password: string, options: KdfOptions = {}): Promise<void> {
      const vault = await requireVault();
      const mnemonic = await openVault(vault, password, options);
      begin(WalletAccount.fromMnemonic(mnemonic, vault.network), vault.network);
    },

    /** Unlocks with a vault key (mobile: read from the biometric-protected keychain item). */
    async unlockWithKey(key: Uint8Array): Promise<void> {
      const vault = await requireVault();
      const mnemonic = openVaultWithKey(vault, key);
      begin(WalletAccount.fromMnemonic(mnemonic, vault.network), vault.network);
    },

    /** Re-checks the password (WALLET.md: re-enter password to send). */
    async confirmPassword(password: string, options: KdfOptions = {}): Promise<void> {
      await openVault(await requireVault(), password, options);
      session.touch();
    },

    /** Re-checks a vault key (mobile: biometric confirmation before sending). */
    async confirmKey(key: Uint8Array): Promise<void> {
      openVaultWithKey(await requireVault(), key);
      session.touch();
    },

    /** The vault key for this password (to turn on biometric unlock). Caller wipes it. */
    async vaultKey(password: string, options: KdfOptions = {}): Promise<Uint8Array> {
      return deriveVaultKey(await requireVault(), password, options);
    },

    lock(): void {
      account?.wipe();
      account = null;
      if (timer) clearTimeout(timer);
      timer = null;
      if (status.state === 'unlocked') set({ state: 'locked', network: status.network });
    },

    /** Removes the wallet from this device (the recovery phrase is the only way back). */
    async remove(): Promise<void> {
      session.lock();
      await storage.clear();
      set({ state: 'none' });
    },

    /** Activity resets the auto-lock timer. */
    touch(): void {
      if (!account) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        session.lock();
      }, autoLockMs);
    },

    address(chain: Chain, index: number, type: AddressType = 'p2mr'): DerivedAddress {
      return requireAccount().address(chain, index, type);
    },

    sign(plan: TxPlan): SignedTransaction {
      session.touch();
      return requireAccount().signTransaction(plan);
    },
  };
  return session;
}
