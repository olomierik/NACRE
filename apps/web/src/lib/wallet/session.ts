import {
  WalletAccount,
  type PearlNetwork,
  type SignedTransaction,
  type TxPlan,
  type Chain,
  type DerivedAddress,
} from '@nacre/wallet-core';
import { defaultMeta, walletStorage } from './storage';
import { createVault, openVault, type VaultRecord } from './vault';

/**
 * The unlocked wallet lives here, in module memory: never in React state, storage, URLs,
 * logs or error reports (docs/WALLET.md). React reads only `status` through
 * useSyncExternalStore. Locking (manual, or after 5 minutes without activity) wipes the key.
 */
export const AUTO_LOCK_MS = 5 * 60_000;

export type WalletStatus =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'locked'; network: PearlNetwork }
  | { state: 'unlocked'; network: PearlNetwork };

let status: WalletStatus = { state: 'loading' };
let account: WalletAccount | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: WalletStatus) {
  status = next;
  for (const l of listeners) l();
}

export const walletSession = {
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
    const vault = await walletStorage.get('vault');
    set(vault ? { state: 'locked', network: vault.network } : { state: 'none' });
  },

  /** Encrypts and stores a new or imported phrase, then unlocks it. */
  async create(mnemonic: string, password: string, network: PearlNetwork): Promise<void> {
    const unlocked = WalletAccount.fromMnemonic(mnemonic, network); // validates the phrase
    const vault = await createVault(mnemonic, password, network);
    await walletStorage.set('vault', vault);
    if (!(await walletStorage.get('meta'))) {
      await walletStorage.set('meta', defaultMeta(network));
    }
    unlock(unlocked, network);
  },

  async unlock(password: string): Promise<void> {
    const vault = await requireVault();
    const mnemonic = await openVault(vault, password);
    unlock(WalletAccount.fromMnemonic(mnemonic, vault.network), vault.network);
  },

  /** Re-checks the password (WALLET.md: re-enter password to send). */
  async confirmPassword(password: string): Promise<void> {
    await openVault(await requireVault(), password);
    this.touch();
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
    this.lock();
    await walletStorage.clear();
    set({ state: 'none' });
  },

  /** Activity resets the auto-lock timer. */
  touch(): void {
    if (!account) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      walletSession.lock();
    }, AUTO_LOCK_MS);
  },

  address(chain: Chain, index: number): DerivedAddress {
    return requireAccount().address(chain, index);
  },

  sign(plan: TxPlan): SignedTransaction {
    this.touch();
    return requireAccount().signTransaction(plan);
  },
};

function unlock(next: WalletAccount, network: PearlNetwork) {
  account?.wipe();
  account = next;
  set({ state: 'unlocked', network });
  walletSession.touch();
}

function requireAccount(): WalletAccount {
  if (!account) throw new Error('The wallet is locked.');
  return account;
}

async function requireVault(): Promise<VaultRecord> {
  const vault = await walletStorage.get('vault');
  if (!vault) throw new Error('No wallet on this device.');
  return vault;
}
