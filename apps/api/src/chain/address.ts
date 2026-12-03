import { bech32m } from '@scure/base';

/**
 * Pearl address validation (no keys involved). Rules from pearl-research-labs/pearl@88b0d21
 * node/btcutil/address.go: only bech32m witness v1 (Taproot) and v2 (P2MR, BIP-360)
 * addresses exist; v0 and legacy formats are rejected. HRPs from node/chaincfg/params.go.
 */
export type PearlNetwork = 'mainnet' | 'testnet' | 'testnet2' | 'regtest';

export const HRP: Record<PearlNetwork, string> = {
  mainnet: 'prl',
  testnet: 'tprl',
  testnet2: 'tprl',
  regtest: 'rprl',
};

export type AddressCheck =
  { ok: true; address: string; witnessVersion: 1 | 2 } | { ok: false; reason: string };

export function checkPearlAddress(input: string, network: PearlNetwork): AddressCheck {
  const address = input.trim();
  const lower = address.toLowerCase();
  // Mixed case is invalid in bech32; all-uppercase is valid but we store lowercase.
  if (address !== lower && address !== address.toUpperCase()) {
    return { ok: false, reason: 'mixed-case address' };
  }
  const hrp = HRP[network];
  if (!lower.startsWith(`${hrp}1`)) {
    const other = Object.entries(HRP).find(([, p]) => lower.startsWith(`${p}1`));
    return {
      ok: false,
      reason: other
        ? `address is for ${other[0]}, not ${network}`
        : `not a Pearl ${network} address`,
    };
  }
  let words: number[];
  try {
    words = bech32m.decode(lower as `${string}1${string}`, 90).words;
  } catch {
    return { ok: false, reason: 'invalid checksum or encoding' };
  }
  const version = words[0];
  if (version !== 1 && version !== 2) {
    return { ok: false, reason: `unsupported witness version ${String(version)}` };
  }
  const program = bech32m.fromWordsUnsafe(words.slice(1));
  if (!program || program.length !== 32) {
    return { ok: false, reason: 'invalid witness program length' };
  }
  return { ok: true, address: lower, witnessVersion: version };
}
