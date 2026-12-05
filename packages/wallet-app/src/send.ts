import {
  scriptType,
  type AddressCheck,
  type PearlNetwork,
  type TxPlan,
  type Utxo,
  planSweep,
} from '@nacre/wallet-core';
import { foreignTokenWarning, poisoningMatch, validateRecipient } from './guards.js';
import type { AddressBookEntry, WalletMeta } from './meta.js';
import type { WalletSnapshot } from './scan.js';

/** Everything the send screen shows about a recipient before the user can continue. */
export interface RecipientAssessment {
  check: AddressCheck;
  /** Rule 3: a known address that this one imitates (same first and last 4 characters). */
  poisonedLike: string | null;
  /** Rule 2: warning when the address belongs to a chain where look-alike tokens live. */
  foreignWarning: string | null;
  /** The address book entry, if the address is saved. */
  saved: AddressBookEntry | undefined;
  /** The address is one of this wallet's own. */
  toSelf: boolean;
}

export function assessRecipient(
  input: string,
  network: PearlNetwork,
  meta: WalletMeta,
  ownAddresses: readonly string[],
): RecipientAssessment {
  const check = validateRecipient(input.trim(), network);
  const known = [
    ...meta.addressBook.map((e) => e.address),
    ...meta.recentRecipients,
    ...ownAddresses,
  ];
  return {
    check,
    poisonedLike: check.ok ? poisoningMatch(check.address, known, network) : null,
    foreignWarning: foreignTokenWarning(check),
    saved: check.ok ? meta.addressBook.find((e) => e.address === check.address) : undefined,
    toSelf: check.ok && ownAddresses.includes(check.address),
  };
}

/** The coins a payment may spend (immature mining rewards excluded). */
export function spendableUtxos(snapshot: WalletSnapshot): Utxo[] {
  return snapshot.utxos
    .filter((u) => u.spendable)
    .map((u) => ({
      txid: u.txid,
      vout: u.vout,
      valueGrains: BigInt(u.valueGrains),
      scriptHex: u.scriptHex,
      chain: u.chain,
      index: u.index,
      spendable: true,
    }));
}

/**
 * Coins on Taproot addresses. A Taproot address is its public key, so a large enough
 * quantum computer could take these; P2MR coins only reveal their key when spent.
 */
export function quantumExposedUtxos(snapshot: WalletSnapshot): Utxo[] {
  return spendableUtxos(snapshot).filter((u) => scriptType(u.scriptHex) === 'taproot');
}

/** Moves every spendable Taproot coin to this wallet's next P2MR change address. */
export function planProtectCoins(
  snapshot: WalletSnapshot,
  network: PearlNetwork,
  feeRate: bigint,
): TxPlan {
  return planSweep({
    network,
    utxos: quantumExposedUtxos(snapshot),
    to: snapshot.nextChange.address,
    feeRate,
  });
}
