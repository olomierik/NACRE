/**
 * Pearl network parameters. Every value is from the official source,
 * pearl-research-labs/pearl@88b0d21 node/chaincfg/params.go (see docs/DECISIONS.md,
 * "Verified Pearl facts").
 */
export type PearlNetwork = 'mainnet' | 'testnet' | 'testnet2' | 'regtest';

export interface NetworkParams {
  readonly name: PearlNetwork;
  /** bech32m human-readable part. */
  readonly hrp: string;
  /** BIP-44 coin type: `HDCoinTypePearl` on mainnet, `HDCoinTypeTestnet` (1) elsewhere. */
  readonly coinType: number;
  readonly isTestnet: boolean;
}

export const NETWORKS: Readonly<Record<PearlNetwork, NetworkParams>> = {
  mainnet: { name: 'mainnet', hrp: 'prl', coinType: 808276, isTestnet: false },
  testnet: { name: 'testnet', hrp: 'tprl', coinType: 1, isTestnet: true },
  testnet2: { name: 'testnet2', hrp: 'tprl', coinType: 1, isTestnet: true },
  regtest: { name: 'regtest', hrp: 'rprl', coinType: 1, isTestnet: true },
};

export function networkParams(network: PearlNetwork): NetworkParams {
  return NETWORKS[network];
}
