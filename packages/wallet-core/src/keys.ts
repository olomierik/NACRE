import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { p2tr } from '@scure/btc-signer';
import { encodeAddress } from './address.js';
import { WalletError } from './errors.js';
import { mnemonicToSeed } from './mnemonic.js';
import { networkParams, type PearlNetwork } from './networks.js';
import { signPlan, type SignedTransaction, type TxPlan } from './tx.js';
import type { Chain } from './types.js';

/**
 * BIP-86 keys exactly as the official wallet derives them: standard BIP-32 from the
 * BIP-39 seed, path m/86'/coin'/account'/chain/index, Taproot key-path addresses for both
 * receive (chain 0) and change (chain 1) (pearl@88b0d21 wallet/waddrmgr/scoped_manager.go,
 * wallet/waddrmgr/address.go). Checked against vectors from Pearl's own code.
 */
export const RECEIVE: Chain = 0;
export const CHANGE: Chain = 1;
const MAX_INDEX = 0x7fffffff; // non-hardened BIP-32 indices

export interface DerivedAddress {
  readonly network: PearlNetwork;
  readonly path: string;
  readonly chain: Chain;
  readonly index: number;
  readonly address: string;
  /** Untweaked x-only public key (hex), the Taproot internal key. */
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

/**
 * One account of an HD wallet. Holds the account's extended private key in memory only
 * (a true private field: not enumerable, not serialisable); call `wipe()` on lock.
 */
export class WalletAccount {
  readonly network: PearlNetwork;
  readonly account: number;
  readonly path: string;
  #node: HDKey | null;

  private constructor(node: HDKey, network: PearlNetwork, account: number, path: string) {
    this.#node = node;
    this.network = network;
    this.account = account;
    this.path = path;
  }

  static fromSeed(seed: Uint8Array, network: PearlNetwork, account = 0): WalletAccount {
    if (!Number.isSafeInteger(account) || account < 0 || account > MAX_INDEX) {
      throw new WalletError('invalid_path', 'account must be an integer from 0 to 2^31-1');
    }
    const path = `m/86'/${String(networkParams(network).coinType)}'/${String(account)}'`;
    const master = HDKey.fromMasterSeed(seed);
    const node = master.derive(path);
    master.wipePrivateData();
    return new WalletAccount(node, network, account, path);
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

  #requireNode(): HDKey {
    if (!this.#node) throw new WalletError('wallet_wiped', 'This wallet is locked.');
    return this.#node;
  }

  #child(chain: Chain, index: number): HDKey {
    return this.#requireNode().deriveChild(chain).deriveChild(index);
  }

  address(chain: Chain, index: number): DerivedAddress {
    assertIndex(chain, index);
    const child = this.#child(chain, index);
    const internalKey = xOnly(child);
    child.wipePrivateData();
    const script = p2tr(internalKey).script;
    return {
      network: this.network,
      path: `${this.path}/${String(chain)}/${String(index)}`,
      chain,
      index,
      address: encodeAddress(1, script.slice(2), this.network),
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
      (chain, index) => {
        assertIndex(chain, index);
        const child = this.#child(chain, index);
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
    this.#node = null;
  }

  /** Safe to log or serialise: no key material. */
  toJSON(): { network: PearlNetwork; account: number; path: string } {
    return { network: this.network, account: this.account, path: this.path };
  }
}

function xOnly(node: HDKey): Uint8Array {
  /* v8 ignore next -- derived keys always carry a public key */
  if (!node.publicKey) throw new WalletError('invalid_path', 'missing public key');
  return node.publicKey.slice(1);
}
