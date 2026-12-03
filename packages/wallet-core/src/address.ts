import { bech32m, hex } from '@scure/base';
import { WalletError } from './errors.js';
import { NETWORKS, networkParams, type PearlNetwork } from './networks.js';

/**
 * Pearl addresses (pearl@88b0d21 node/btcutil/address.go, node/txscript/standard.go): only
 * bech32m witness v1 (Taproot, `prl1p…`) and v2 (P2MR / BIP-360, `prl1z…`) exist, each with
 * a 32-byte program. Output scripts are `OP_1 <32>` and `OP_2 <32>`.
 */
export type WitnessVersion = 1 | 2;

export type AddressProblem =
  | 'empty'
  | 'ethereum'
  | 'bitcoin'
  | 'tron'
  | 'solana'
  | 'wrong_network'
  | 'mixed_case'
  | 'bad_checksum'
  | 'unsupported_version'
  | 'bad_length'
  | 'not_pearl';

export type AddressCheck =
  | {
      ok: true;
      /** Canonical lower-case form. */
      address: string;
      witnessVersion: WitnessVersion;
      program: Uint8Array;
      script: Uint8Array;
    }
  | { ok: false; problem: AddressProblem; message: string };

const BASE58 = '[1-9A-HJ-NP-Za-km-z]';
const OP_1 = 0x51;
const OP_2 = 0x52;
const OP_DATA_32 = 0x20;

function fail(problem: AddressProblem, message: string): AddressCheck {
  return { ok: false, problem, message };
}

/**
 * Validates `input` as a Pearl address on `network`. Failures name the likely mistake
 * (WALLET.md mistake-proofing rule 1) and never echo the input back.
 */
export function checkAddress(input: string, network: PearlNetwork): AddressCheck {
  const { hrp } = networkParams(network);
  const prefix = `${hrp}1…`;
  const address = input.trim();
  if (address === '') return fail('empty', 'Enter a Pearl address.');
  const lower = address.toLowerCase();

  if (/^0x[0-9a-f]{40}$/i.test(address)) {
    return fail(
      'ethereum',
      `This looks like an Ethereum address (0x…). Pearl uses addresses starting with ${prefix}`,
    );
  }
  if (/^(bc|tb|bcrt)1/.test(lower) || new RegExp(`^[13]${BASE58}{25,34}$`).test(address)) {
    return fail(
      'bitcoin',
      `This looks like a Bitcoin address. Pearl uses addresses starting with ${prefix}`,
    );
  }
  if (new RegExp(`^T${BASE58}{33}$`).test(address)) {
    return fail(
      'tron',
      `This looks like a Tron (TRC-20) address. Pearl uses addresses starting with ${prefix}`,
    );
  }
  if (new RegExp(`^${BASE58}{32,44}$`).test(address)) {
    return fail(
      'solana',
      `This looks like a Solana address. Pearl uses addresses starting with ${prefix}`,
    );
  }
  if (!lower.startsWith(`${hrp}1`)) {
    const other = Object.values(NETWORKS).find((n) => lower.startsWith(`${n.hrp}1`));
    if (other) {
      return fail(
        'wrong_network',
        other.isTestnet
          ? `This is a Pearl test-network address; this wallet is on ${network}.`
          : `This is a Pearl mainnet address; this wallet is on ${network}.`,
      );
    }
    return fail('not_pearl', `Not a Pearl address. Pearl addresses start with ${prefix}`);
  }
  // bech32 forbids mixed case; all upper-case is valid (QR codes) and stored lower-case.
  if (address !== lower && address !== address.toUpperCase()) {
    return fail('mixed_case', 'This address mixes upper- and lower-case letters; it is invalid.');
  }

  let words: number[];
  try {
    words = bech32m.decode(lower as `${string}1${string}`, 90).words;
  } catch {
    return fail(
      'bad_checksum',
      'This address has a typo (its checksum does not match). Copy it again.',
    );
  }
  const version = words[0];
  if (version !== 1 && version !== 2) {
    return fail('unsupported_version', 'This kind of Pearl address is not supported.');
  }
  const program = bech32m.fromWordsUnsafe(words.slice(1));
  if (program?.length !== 32) {
    return fail('bad_length', 'This address is malformed (wrong length).');
  }
  return {
    ok: true,
    address: lower,
    witnessVersion: version,
    program,
    script: witnessScript(version, program),
  };
}

function witnessScript(version: WitnessVersion, program: Uint8Array): Uint8Array {
  const script = new Uint8Array(34);
  script[0] = version === 1 ? OP_1 : OP_2;
  script[1] = OP_DATA_32;
  script.set(program, 2);
  return script;
}

/** The output script (scriptPubKey) for a valid address; throws `invalid_address`. */
export function addressToScript(address: string, network: PearlNetwork): Uint8Array {
  const c = checkAddress(address, network);
  if (!c.ok) throw new WalletError('invalid_address', c.message, { problem: c.problem });
  return c.script;
}

/** Encodes a 32-byte witness program as an address on `network`. */
export function encodeAddress(
  version: WitnessVersion,
  program: Uint8Array,
  network: PearlNetwork,
): string {
  if (program.length !== 32) {
    throw new WalletError('invalid_address', 'A Pearl witness program is 32 bytes.');
  }
  return bech32m.encode(networkParams(network).hrp, [version, ...bech32m.toWords(program)]);
}

/** The address an output script pays, or null for scripts that are not v1/v2 outputs. */
export function scriptToAddress(script: Uint8Array | string, network: PearlNetwork): string | null {
  const s = typeof script === 'string' ? hex.decode(script) : script;
  if (s.length !== 34 || s[1] !== OP_DATA_32) return null;
  const version = s[0] === OP_1 ? 1 : s[0] === OP_2 ? 2 : null;
  return version === null ? null : encodeAddress(version, s.slice(2), network);
}
