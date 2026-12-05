import { p2tr } from '@scure/btc-signer';
import { TAP_LEAF_VERSION, tapLeafHash } from '@scure/btc-signer/payment.js';
import { WalletError } from './errors.js';
import type { AddressType } from './types.js';

/**
 * Pay-to-Merkle-root (P2MR, BIP-360) outputs with a single Schnorr leaf, as Pearl's
 * consensus code checks them (pearl@81327bd node/txscript/engine.go verifyMerkleRootSpend,
 * node/txscript/taproot.go ParseMerkleRootControlBlock / VerifyMerkleRootLeafCommitment):
 *
 * - The output is `OP_2 <32-byte Merkle root>` and has no key path.
 * - The leaf is a tapscript (leaf version 0xc0) `<32-byte x-only key> OP_CHECKSIG`. Its
 *   hash is the standard `TapLeaf` tagged hash (chainhash.TagTapLeaf); with one leaf the
 *   Merkle root is that hash.
 * - A spend's witness is `[signature, leaf script, control block]`. The control block is
 *   one byte, the leaf version with the parity bit set (BIP-360 requires bit 0 = 1), with no
 *   proof nodes for a one-leaf tree.
 * - The signature is BIP-340 Schnorr over the BIP-342 tapscript sighash (ext flag 1, leaf
 *   hash, key version 0, no code separator); sighash.go has no P2MR-specific change.
 *
 * Only hashing and script assembly happen here. Hashes and signatures come from
 * @scure/btc-signer and @noble (CLAUDE.md rule 3).
 */

const OP_CHECKSIG = 0xac;
const OP_DATA_32 = 0x20;
const OP_2 = 0x52;

export interface P2mrLeaf {
  /** `<key> OP_CHECKSIG` (34 bytes). */
  leafScript: Uint8Array;
  /** The Merkle root: the address's witness program (32 bytes). */
  root: Uint8Array;
  /** `OP_2 <root>` (34 bytes). */
  script: Uint8Array;
  /** One byte: leaf version 0xc0 with the parity bit set (0xc1). */
  controlBlock: Uint8Array;
}

/** The P2MR output for a single Schnorr key. */
export function p2mrSingleKey(xOnlyKey: Uint8Array): P2mrLeaf {
  if (xOnlyKey.length !== 32) {
    throw new WalletError('invalid_path', 'A Schnorr public key is 32 bytes.');
  }
  const leafScript = new Uint8Array(34);
  leafScript[0] = OP_DATA_32;
  leafScript.set(xOnlyKey, 1);
  leafScript[33] = OP_CHECKSIG;
  const root = tapLeafHash(leafScript, TAP_LEAF_VERSION);
  const script = new Uint8Array(34);
  script[0] = OP_2;
  script[1] = OP_DATA_32;
  script.set(root, 2);
  return { leafScript, root, script, controlBlock: Uint8Array.of(TAP_LEAF_VERSION | 0x01) };
}

/** The output script a key pays to: BIP-86 Taproot (key path), or a one-leaf P2MR. */
export function outputScript(xOnlyKey: Uint8Array, type: AddressType): Uint8Array {
  return type === 'p2mr' ? p2mrSingleKey(xOnlyKey).script : p2tr(xOnlyKey).script;
}
