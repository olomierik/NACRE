/** BIP-32 chain within an account: 0 = receive, 1 = change. */
export type Chain = 0 | 1;

/**
 * The two kinds of Pearl output this wallet holds keys for.
 * - `taproot`: BIP-86 key-path (`prl1p…`), what Pearl's own wallet uses. The address is the
 *   public key, so a large quantum computer could recover the private key from it.
 * - `p2mr`: BIP-360 pay-to-Merkle-root (`prl1z…`) with one Schnorr leaf. The address is a
 *   hash of the leaf; the public key is only revealed when the coin is spent.
 */
export type AddressType = 'taproot' | 'p2mr';

/** Key material handed to the signer for one input; wiped right after use. */
export interface InputKey {
  readonly privateKey: Uint8Array;
  /** x-only public key (32 bytes): the Taproot internal key, or the P2MR leaf key. */
  readonly internalKey: Uint8Array;
  wipe(): void;
}

export type KeyProvider = (chain: Chain, index: number, type: AddressType) => InputKey;
