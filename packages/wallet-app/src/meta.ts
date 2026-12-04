import type { PearlNetwork } from '@nacre/wallet-core';
import type { VaultRecord } from './vault.js';

/**
 * What a wallet keeps on the device besides the encrypted vault: non-secret settings.
 * Web stores it in IndexedDB, mobile in the app's private files. Never on the server.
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

/** How many paid addresses are remembered for the poisoning check. */
export const RECENT_RECIPIENTS = 50;

/** Puts an address first in the recently-paid list (deduplicated, capped). */
export function rememberRecipient(meta: WalletMeta, address: string): WalletMeta {
  const recent = [address, ...meta.recentRecipients.filter((a) => a !== address)];
  return { ...meta, recentRecipients: recent.slice(0, RECENT_RECIPIENTS) };
}

export interface WalletSchema {
  vault: VaultRecord;
  meta: WalletMeta;
}

/** Device storage for one wallet. Implementations: IndexedDB (web), SecureStore + files (mobile). */
export interface WalletStorage {
  get<K extends keyof WalletSchema>(key: K): Promise<WalletSchema[K] | null>;
  set<K extends keyof WalletSchema>(key: K, value: WalletSchema[K]): Promise<void>;
  /** Removes the wallet from this device. */
  clear(): Promise<void>;
}
