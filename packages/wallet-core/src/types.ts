/** BIP-32 chain within an account: 0 = receive, 1 = change. */
export type Chain = 0 | 1;

/** Key material handed to the signer for one input; wiped right after use. */
export interface InputKey {
  readonly privateKey: Uint8Array;
  /** Untweaked x-only public key (32 bytes). */
  readonly internalKey: Uint8Array;
  wipe(): void;
}

export type KeyProvider = (chain: Chain, index: number) => InputKey;
