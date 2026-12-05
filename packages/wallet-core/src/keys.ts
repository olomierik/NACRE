import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { encodeAddress } from './address.js';
import { WalletError } from './errors.js';
import { mnemonicToSeed } from './mnemonic.js';
import { networkParams, type PearlNetwork } from './networks.js';
import { outputScript } from './p2mr.js';
import { signPlan, type SignedTransaction, type TxPlan } from './tx.js';
import type { AddressType, Chain } from './types.js';

/**
 * BIP-86 keys exactly as the official wallet derives them: standard BIP-32 from the
 * BIP-39 seed, path m/86'/coin'/account'/chain/index, Taproot key-path addresses for both
 * receive (chain 0) and change (chain 1) (pearl@88b0d21 wallet/waddrmgr/scoped_manager.go,
 * wallet/waddrmgr/address.go). Checked against vectors from Pearl's own code.
 *
 * P2MR (quantum-resistant at rest) keys come from a separate branch,
 * m/360'/coin'/account'/chain/index, so a key that sits behind a P2MR hash is never also
 * published as a Taproot address. Pearl's wallet defines no P2MR key scope (pearl@81327bd
 * wallet/waddrmgr/scoped_manager.go has only BIP-86), so purpose 360' (after BIP-360) is
 * Nacre's own convention: these coins restore in Nacre wallets, not in Pearl's own wallet.
 */
export const RECEIVE: Chain = 0;
export const CHANGE: Chain = 1;
export const P2MR_PURPOSE = 360;
const MAX_INDEX = 0x7fffffff; // non-hardened BIP-32 indices

export interface DerivedAddress {
  readonly network: PearlNetwork;
  readonly path: string;
  readonly chain: Chain;
  readonly index: number;
  readonly type: AddressType;
  readonly address: string;
  /** x-only public key (hex): the untweaked Taproot internal key, or the P2MR leaf key. */
  readonly internalKey: string;
  /** Output script (hex). */
  readonly scriptHex: string;
}

function assertIndex(chain: number, index: number): asserts chain is Chain {
  if (chain !== 0 && chain !== 1) {
    throw new WalletError('invalid_path', 'chain must be 0 (receive) or 1 (change)');
  }
  if (!Number.isSafeInteger(index) || index < 0 || index > MAX_INDEX) {
    throw new WalletError('invalid_path', 'index must be an integer from 0 to 2^31-1');
  }
}

function assertType(type: string): asserts type is AddressType {
  // runtime check: callers may be plain JS
  if (type !== 'taproot' && type !== 'p2mr') {
    throw new WalletError('invalid_path', 'address type must be taproot or p2mr');
  }
}

/**
 * One account of an HD wallet. Holds the account's extended private keys in memory only
 * (true private fields: not enumerable, not serialisable); call `wipe()` on lock.
 */
export class WalletAccount {
  readonly network: PearlNetwork;
  readonly account: number;
  /** m/86'/coin'/account' for Taproot addresses. */
  readonly path: string;
  /** m/360'/coin'/account' for P2MR addresses. */
  readonly p2mrPath: string;
  #node: HDKey | null;
  #p2mrNode: HDKey | null;

  private constructor(
    node: HDKey,
    p2mrNode: HDKey,
    network: PearlNetwork,
    account: number,
    path: string,
    p2mrPath: string,
  ) {
    this.#node = node;
    this.#p2mrNode = p2mrNode;
    this.network = network;
    this.account = account;
    this.path = path;
    this.p2mrPath = p2mrPath;
  }

  static fromSeed(seed: Uint8Array, network: PearlNetwork, account = 0): WalletAccount {
    if (!Number.isSafeInteger(account) || account < 0 || account > MAX_INDEX) {
      throw new WalletError('invalid_path', 'account must be an integer from 0 to 2^31-1');
    }
    const coin = String(networkParams(network).coinType);
    const path = `m/86'/${coin}'/${String(account)}'`;
    const p2mrPath = `m/${String(P2MR_PURPOSE)}'/${coin}'/${String(account)}'`;
    const master = HDKey.fromMasterSeed(seed);
    const node = master.derive(path);
    const p2mrNode = master.derive(p2mrPath);
    master.wipePrivateData();
    return new WalletAccount(node, p2mrNode, network, account, path, p2mrPath);
  }

  static fromMnemonic(mnemonic: string, network: PearlNetwork, account = 0): WalletAccount {
    const seed = mnemonicToSeed(mnemonic);
    try {
      return WalletAccount.fromSeed(seed, network, account);
    } finally {
      seed.fill(0);
    }
  }

  get wiped(): boolean {
    return this.#node === null;
  }

  #child(chain: Chain, index: number, type: AddressType): HDKey {
    const node = type === 'p2mr' ? this.#p2mrNode : this.#node;
    if (!node) throw new WalletError('wallet_wiped', 'This wallet is locked.');
    return node.deriveChild(chain).deriveChild(index);
  }

  /**
   * The address at chain/index. `taproot` (the default) matches Pearl's own wallet;
   * `p2mr` keeps the public key hidden until the coin is spent.
   */
  address(chain: Chain, index: number, type: AddressType = 'taproot'): DerivedAddress {
    assertIndex(chain, index);
    assertType(type);
    const child = this.#child(chain, index, type);
    const internalKey = xOnly(child);
    child.wipePrivateData();
    const script = outputScript(internalKey, type);
    return {
      network: this.network,
      path: `${type === 'p2mr' ? this.p2mrPath : this.path}/${String(chain)}/${String(index)}`,
      chain,
      index,
      type,
      address: encodeAddress(type === 'p2mr' ? 2 : 1, script.slice(2), this.network),
      internalKey: hex.encode(internalKey),
      scriptHex: hex.encode(script),
    };
  }

  /** Signs a plan from `planTransaction` / `planSweep` with this account's keys. */
  signTransaction(plan: TxPlan, opts: { auxRand?: Uint8Array } = {}): SignedTransaction {
    if (plan.network !== this.network) {
      throw new WalletError('key_mismatch', 'This transaction is for a different network.');
    }
    return signPlan(
      plan,
      (chain, index, type) => {
        assertIndex(chain, index);
        assertType(type);
        const child = this.#child(chain, index, type);
        const privateKey = child.privateKey;
        /* v8 ignore next 3 -- a derived child of a private node always has a private key */
        if (!privateKey) throw new WalletError('wallet_wiped', 'This wallet is locked.');
        return {
          privateKey,
          internalKey: xOnly(child),
          wipe: () => {
            child.wipePrivateData();
          },
        };
      },
      opts.auxRand,
    );
  }

  /** Erases the private key material. The account can't sign or derive afterwards. */
  wipe(): void {
    this.#node?.wipePrivateData();
    this.#p2mrNode?.wipePrivateData();
    this.#node = null;
    this.#p2mrNode = null;
  }

  /** Safe to log or serialise: no key material. */
  toJSON(): { network: PearlNetwork; account: number; path: string; p2mrPath: string } {
    return {
      network: this.network,
      account: this.account,
      path: this.path,
      p2mrPath: this.p2mrPath,
    };
  }
}

function xOnly(node: HDKey): Uint8Array {
  /* v8 ignore next -- derived keys always carry a public key */
  if (!node.publicKey) throw new WalletError('invalid_path', 'missing public key');
  return node.publicKey.slice(1);
}
