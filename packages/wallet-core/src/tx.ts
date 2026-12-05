import { randomBytes } from '@noble/hashes/utils.js';
import { hex } from '@scure/base';
import { SigHash, Transaction } from '@scure/btc-signer';
import { signSchnorr } from '@scure/btc-signer/utils.js';
import { checkAddress, scriptToAddress } from './address.js';
import { MAX_GRAINS } from './amount.js';
import { WalletError } from './errors.js';
import type { PearlNetwork } from './networks.js';
import { outputScript, p2mrSingleKey } from './p2mr.js';
import type { AddressType, Chain, InputKey, KeyProvider } from './types.js';

/**
 * Transaction building and signing. Pearl transactions are Bitcoin's segwit format and the
 * Taproot sighash is BIP-341 with no extra fields (pearl@88b0d21 node/wire/msgtx.go,
 * node/txscript/sighash.go). Like the official wallet (wallet/wallet/txauthor/author.go)
 * we build version-1 transactions and sign key-path spends with SIGHASH_DEFAULT.
 * P2MR coins are spent through their one Schnorr leaf, also with SIGHASH_DEFAULT (see
 * p2mr.ts for the consensus rules).
 */

/** Outputs below this are dust and won't relay: btcd's IsDust rule for a 34-byte witness
 *  output at the default 1000 grains/kB relay fee (node/mempool/policy.go). */
export const DUST_THRESHOLD = 333n;
/** Minimum relay fee: 1000 grains/kB = 1 grain/vB (node/mempool/policy.go). */
export const MIN_FEE_RATE = 1n;
/** The node rejects fee rates above 0.1 PRL/kvB = 10,000 grains/vB (node/rpcserver.go
 *  defaultMaxFeeRate), so anything higher is a mistake. */
export const MAX_FEE_RATE = 10_000n;
/** Standard transaction weight limit (node/mempool/policy.go maxStandardTxWeight). */
const MAX_STANDARD_WEIGHT = 400_000;

const TX_VERSION = 1;
// Weights in weight units (WU): non-witness bytes ×4, witness bytes ×1.
const WU_INPUT_BASE = (32 + 4 + 1 + 4) * 4; // outpoint, empty scriptSig, sequence
const WU_INPUT: Record<AddressType, number> = {
  // witness [sig]
  taproot: WU_INPUT_BASE + (1 + 1 + 64),
  // witness [sig, leaf script (34), control block (1)]
  p2mr: WU_INPUT_BASE + (1 + (1 + 64) + (1 + 34) + (1 + 1)),
};
const WU_OUTPUT = (8 + 1 + 34) * 4; // value, script length, OP_n <32>
const WU_SEGWIT_MARKER = 2;

export interface Utxo {
  txid: string;
  vout: number;
  valueGrains: bigint;
  /** Output script (hex) as returned by /wallet/utxos. */
  scriptHex: string;
  /** Where this wallet derived the receiving address. */
  chain: Chain;
  index: number;
  /** Immature coinbase outputs are `false`; they are never selected. */
  spendable?: boolean;
}

export interface Recipient {
  address: string;
  grains: bigint;
}

export interface ChangeAddress {
  address: string;
  chain: Chain;
  index: number;
}

export interface PlannedOutput {
  address: string;
  grains: bigint;
  scriptHex: string;
  /** Set when the output returns change to this wallet. */
  change: { chain: Chain; index: number } | null;
}

export interface TxPlan {
  network: PearlNetwork;
  inputs: Utxo[];
  outputs: PlannedOutput[];
  /** Sum of non-change outputs. */
  sendGrains: bigint;
  changeGrains: bigint;
  feeGrains: bigint;
  /** grains per virtual byte. */
  feeRate: bigint;
  vsize: number;
}

export interface SignedTransaction {
  hex: string;
  txid: string;
  feeGrains: bigint;
  vsize: number;
}

function varIntSize(n: number): number {
  return n < 0xfd ? 1 : n <= 0xffff ? 3 : 5;
}

/** Which kind of coin an output script is, or null if this wallet can't spend that kind. */
export function scriptType(scriptHex: string): AddressType | null {
  return /^5120[0-9a-f]{64}$/.test(scriptHex)
    ? 'taproot'
    : /^5220[0-9a-f]{64}$/.test(scriptHex)
      ? 'p2mr'
      : null;
}

/**
 * Weight of a transaction spending `inputs` into `outputs` v1/v2 outputs. `inputs` is
 * the kind of each coin, or a count of Taproot coins.
 */
export function estimateWeight(inputs: number | readonly AddressType[], outputs: number): number {
  const types = typeof inputs === 'number' ? Array<AddressType>(inputs).fill('taproot') : inputs;
  const base = (4 + varIntSize(types.length) + varIntSize(outputs) + 4) * 4;
  const ins = types.reduce((w, t) => w + WU_INPUT[t], 0);
  return base + WU_SEGWIT_MARKER + ins + outputs * WU_OUTPUT;
}

/** Exact virtual size: Schnorr signatures are always 64 bytes. */
export function estimateVsize(inputs: number | readonly AddressType[], outputs: number): number {
  return Math.ceil(estimateWeight(inputs, outputs) / 4);
}

const typesOf = (coins: readonly Utxo[]): AddressType[] =>
  coins.map((c) => scriptType(c.scriptHex) as AddressType); // checked by checkUtxos

function checkFeeRate(feeRate: bigint): void {
  if (feeRate < MIN_FEE_RATE || feeRate > MAX_FEE_RATE) {
    throw new WalletError(
      'invalid_fee_rate',
      `Fee rate must be between ${MIN_FEE_RATE.toString()} and ${MAX_FEE_RATE.toString()} grains/vB.`,
    );
  }
}

function checkUtxos(utxos: readonly Utxo[]): Utxo[] {
  const seen = new Set<string>();
  const out: Utxo[] = [];
  for (const u of utxos) {
    const key = `${u.txid}:${String(u.vout)}`;
    const valid =
      /^[0-9a-f]{64}$/.test(u.txid) &&
      Number.isSafeInteger(u.vout) &&
      u.vout >= 0 &&
      u.valueGrains > 0n &&
      u.valueGrains <= MAX_GRAINS &&
      scriptType(u.scriptHex) !== null &&
      [0, 1].includes(u.chain) && // runtime check: callers may be plain JS
      Number.isSafeInteger(u.index) &&
      u.index >= 0;
    if (!valid || seen.has(key)) {
      throw new WalletError('invalid_utxo', `Unusable coin ${key}.`);
    }
    seen.add(key);
    if (u.spendable !== false) out.push(u);
  }
  // Largest first, then a stable order, so the same inputs always give the same plan.
  return out.sort((a, b) =>
    a.valueGrains !== b.valueGrains
      ? a.valueGrains > b.valueGrains
        ? -1
        : 1
      : a.txid !== b.txid
        ? a.txid < b.txid
          ? -1
          : 1
        : a.vout - b.vout,
  );
}

function toOutput(
  address: string,
  grains: bigint,
  network: PearlNetwork,
  change: PlannedOutput['change'] = null,
): PlannedOutput {
  const c = checkAddress(address, network);
  if (!c.ok) throw new WalletError('invalid_address', c.message, { problem: c.problem });
  if (grains < DUST_THRESHOLD) {
    throw new WalletError(
      'dust_output',
      `Each payment must be at least ${DUST_THRESHOLD.toString()} grains.`,
    );
  }
  if (grains > MAX_GRAINS) throw new WalletError('invalid_amount', 'Amount is too large.');
  return { address: c.address, grains, scriptHex: hex.encode(c.script), change };
}

function finishPlan(
  network: PearlNetwork,
  inputs: Utxo[],
  outputs: PlannedOutput[],
  feeRate: bigint,
): TxPlan {
  const weight = estimateWeight(typesOf(inputs), outputs.length);
  if (weight > MAX_STANDARD_WEIGHT) {
    throw new WalletError(
      'invalid_utxo',
      'Too many coins for one transaction. Send a smaller amount first.',
    );
  }
  const total = inputs.reduce((s, u) => s + u.valueGrains, 0n);
  const out = outputs.reduce((s, o) => s + o.grains, 0n);
  const sendGrains = outputs.filter((o) => !o.change).reduce((s, o) => s + o.grains, 0n);
  return {
    network,
    inputs,
    outputs,
    sendGrains,
    changeGrains: out - sendGrains,
    feeGrains: total - out,
    feeRate,
    vsize: Math.ceil(weight / 4),
  };
}

export interface PlanOptions {
  network: PearlNetwork;
  utxos: readonly Utxo[];
  recipients: readonly Recipient[];
  /** grains/vB, e.g. from GET /wallet/fee-estimate. */
  feeRate: bigint;
  /** An unused change address from `account.address(CHANGE, i)`. */
  change: ChangeAddress;
  /** Where the change output goes. Random by default, as the official wallet does
   *  (pearl@88b0d21 wallet/wallet/createtx.go calls RandomizeChangePosition). */
  changePosition?: 'random' | 'last';
}

/**
 * Chooses coins (largest first) to pay `recipients` at `feeRate`, adding a change output
 * unless the change would be dust (then it goes to the fee).
 */
export function planTransaction(opts: PlanOptions): TxPlan {
  const { network, feeRate } = opts;
  checkFeeRate(feeRate);
  if (opts.recipients.length === 0) {
    throw new WalletError('no_recipients', 'Add at least one recipient.');
  }
  const outputs = opts.recipients.map((r) => toOutput(r.address, r.grains, network));
  const amount = outputs.reduce((s, o) => s + o.grains, 0n);
  if (amount > MAX_GRAINS) throw new WalletError('invalid_amount', 'Amount is too large.');
  // Validate the change address up front, whether or not it ends up used.
  const changeOut = toOutput(opts.change.address, DUST_THRESHOLD, network, {
    chain: opts.change.chain,
    index: opts.change.index,
  });

  const coins = checkUtxos(opts.utxos);
  const chosen: Utxo[] = [];
  let total = 0n;
  for (const coin of coins) {
    chosen.push(coin);
    total += coin.valueGrains;
    const feeNoChange = BigInt(estimateVsize(typesOf(chosen), outputs.length)) * feeRate;
    if (total < amount + feeNoChange) continue;
    const feeWithChange = BigInt(estimateVsize(typesOf(chosen), outputs.length + 1)) * feeRate;
    const change = total - amount - feeWithChange;
    if (change < DUST_THRESHOLD) return finishPlan(network, chosen, outputs, feeRate);
    const withChange = [...outputs];
    const at =
      opts.changePosition === 'last'
        ? withChange.length
        : (randomBytes(1)[0] as number) % (withChange.length + 1);
    withChange.splice(at, 0, { ...changeOut, grains: change });
    return finishPlan(network, chosen, withChange, feeRate);
  }
  const needed =
    amount +
    BigInt(estimateVsize(chosen.length > 0 ? typesOf(chosen) : 1, outputs.length)) * feeRate;
  throw new WalletError(
    'insufficient_funds',
    'Not enough spendable PRL for this payment and its fee.',
    {
      neededGrains: needed.toString(),
      availableGrains: total.toString(),
    },
  );
}

/** Sends every spendable coin to `to`, minus the fee ("send max"). */
export function planSweep(opts: {
  network: PearlNetwork;
  utxos: readonly Utxo[];
  to: string;
  feeRate: bigint;
}): TxPlan {
  const { network, feeRate } = opts;
  checkFeeRate(feeRate);
  const coins = checkUtxos(opts.utxos);
  const total = coins.reduce((s, u) => s + u.valueGrains, 0n);
  const fee = BigInt(estimateVsize(coins.length > 0 ? typesOf(coins) : 1, 1)) * feeRate;
  if (coins.length === 0 || total - fee < DUST_THRESHOLD) {
    throw new WalletError('insufficient_funds', 'Not enough spendable PRL to cover the fee.', {
      neededGrains: (fee + DUST_THRESHOLD).toString(),
      availableGrains: total.toString(),
    });
  }
  return finishPlan(network, coins, [toOutput(opts.to, total - fee, network)], feeRate);
}

/**
 * Signs a plan. Every input's script and every change output's script is re-derived from
 * the wallet's own keys first, so a wrong chain/index (or a tampered plan) can't sign the
 * wrong coin or send change away. Private keys are wiped as soon as they are used.
 */
export function signPlan(
  plan: TxPlan,
  keyFor: KeyProvider,
  auxRand?: Uint8Array,
): SignedTransaction {
  const keys: InputKey[] = [];
  try {
    // P2MR inputs are "unknown" to btc-signer: we sign and finalise them ourselves below.
    const tx = new Transaction({
      version: TX_VERSION,
      allowUnknownOutputs: true,
      allowUnknownInputs: true,
    });
    const types = plan.inputs.map((input) => {
      const type = scriptType(input.scriptHex);
      if (!type) {
        throw new WalletError('invalid_utxo', `Unusable coin ${input.txid}:${String(input.vout)}.`);
      }
      return type;
    });
    plan.inputs.forEach((input, i) => {
      const type = types[i] as AddressType;
      const key = keyFor(input.chain, input.index, type);
      keys.push(key);
      const script = outputScript(key.internalKey, type);
      if (hex.encode(script) !== input.scriptHex) {
        throw new WalletError(
          'key_mismatch',
          `Coin ${input.txid}:${String(input.vout)} does not belong to this wallet at ${String(input.chain)}/${String(input.index)}.`,
        );
      }
      tx.addInput({
        txid: input.txid,
        index: input.vout,
        witnessUtxo: { script, amount: input.valueGrains },
        ...(type === 'taproot' ? { tapInternalKey: key.internalKey } : {}),
      });
    });
    for (const output of plan.outputs) {
      if (output.change) {
        const type = scriptType(output.scriptHex);
        if (!type) {
          throw new WalletError(
            'key_mismatch',
            'The change address does not belong to this wallet.',
          );
        }
        const key = keyFor(output.change.chain, output.change.index, type);
        keys.push(key);
        if (hex.encode(outputScript(key.internalKey, type)) !== output.scriptHex) {
          throw new WalletError(
            'key_mismatch',
            'The change address does not belong to this wallet.',
          );
        }
      }
      tx.addOutput({ script: hex.decode(output.scriptHex), amount: output.grains });
    }
    const prevScripts = plan.inputs.map((input) => hex.decode(input.scriptHex));
    const amounts = plan.inputs.map((input) => input.valueGrains);
    plan.inputs.forEach((_, i) => {
      const key = keys[i];
      /* v8 ignore next -- one key was pushed per input above */
      if (!key) throw new WalletError('key_mismatch', 'missing key');
      if (types[i] === 'taproot') {
        tx.signIdx(key.privateKey, i, [SigHash.DEFAULT], auxRand);
        tx.finalizeIdx(i);
        return;
      }
      // P2MR: BIP-342 tapscript sighash for the one leaf; witness [sig, leaf, control].
      const leaf = p2mrSingleKey(key.internalKey);
      const msg = tx.preimageWitnessV1(
        i,
        prevScripts,
        SigHash.DEFAULT,
        amounts,
        undefined,
        leaf.leafScript,
      );
      const sig = signSchnorr(msg, key.privateKey, auxRand);
      tx.updateInput(i, { finalScriptWitness: [sig, leaf.leafScript, leaf.controlBlock] }, true);
    });
    /* v8 ignore next 3 -- invariant: the plan's size and fee are exact */
    if (tx.vsize !== plan.vsize || tx.fee !== plan.feeGrains) {
      throw new WalletError('invalid_utxo', 'Transaction size did not match its plan.');
    }
    return { hex: tx.hex, txid: tx.id, feeGrains: tx.fee, vsize: tx.vsize };
  } finally {
    for (const k of keys) k.wipe();
  }
}

export interface DecodedOutput {
  /** The address the output pays, or null for scripts that are not v1/v2 outputs. */
  address: string | null;
  grains: bigint;
  scriptHex: string;
}

export interface DecodedTransaction {
  txid: string;
  outputs: DecodedOutput[];
}

/**
 * Reads a signed transaction's id and outputs, so a caller can check exactly what it pays
 * before relaying it (Nacre's API checks payout transactions this way).
 */
export function decodeTransaction(rawHex: string, network: PearlNetwork): DecodedTransaction {
  let tx: Transaction;
  try {
    tx = Transaction.fromRaw(hex.decode(rawHex), {
      allowUnknownOutputs: true,
      allowUnknownInputs: true,
    });
  } catch {
    throw new WalletError('invalid_transaction', 'Not a valid Pearl transaction.');
  }
  const outputs: DecodedOutput[] = [];
  for (let i = 0; i < tx.outputsLength; i++) {
    const out = tx.getOutput(i);
    /* v8 ignore next 3 -- a parsed transaction's outputs always have both */
    if (!out.script || out.amount === undefined) {
      throw new WalletError('invalid_transaction', 'Not a valid Pearl transaction.');
    }
    outputs.push({
      address: scriptToAddress(out.script, network),
      grains: out.amount,
      scriptHex: hex.encode(out.script),
    });
  }
  return { txid: tx.id, outputs };
}
