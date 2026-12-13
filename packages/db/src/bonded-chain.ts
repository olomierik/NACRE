/**
 * The guarantee contracts on Base, as the API's workers see them: reads for the indexer
 * (bonds, signing keys, epoch states, claims, payments) and, when a relayer key is set, the
 * writes the protocol pays gas for (epoch roots, finalization, opted-in claims).
 *
 * Money never leaves the contracts through here: roots need two thirds of the monitors'
 * signatures, and claims always pay the buyer's own wallet.
 */
import {
  bondVaultAbi,
  EPOCH_STATES,
  guaranteeRegistryAbi,
  settlementAbi,
  type BondedDeployment,
} from '@aetherpay/contracts';
import { getChain, type OnchainTerms } from '@aetherpay/core';
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  fallback,
  getAddress,
  http,
  parseEventLogs,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';

export type EpochChainState = (typeof EPOCH_STATES)[number];

export interface UsdcTransfer {
  from: string;
  to: string;
  value: bigint;
}

export interface BondedChain {
  readonly deployment: BondedDeployment;
  /** USDC transfers in a transaction, or null if it is unknown or failed. */
  usdcTransfers(tx: Hex): Promise<UsdcTransfer[] | null>;
  bondOf(onchainId: bigint): Promise<bigint>;
  signerOf(onchainId: bigint): Promise<string>;
  providerOf(onchainId: bigint): Promise<string>;
  isPaused(onchainId: bigint): Promise<boolean>;
  /** Maintenance windows announced on chain, Unix ms. */
  maintenanceWindows(onchainId: bigint): Promise<{ start: number; end: number }[]>;
  /** Terms registered for the guarantee (the version in force now). */
  getTerms(onchainId: bigint): Promise<OnchainTerms>;
  epochState(onchainId: bigint, epoch: number): Promise<EpochChainState>;
  claimed(onchainId: bigint, epoch: number, buyer: string): Promise<boolean>;
  /** Guarantee id registered in a transaction by `provider`, if any. */
  registeredIn(tx: Hex, provider: string): Promise<bigint | null>;
  /** Writes: present only with a relayer key. */
  writer?: {
    address: string;
    submitRoot(a: {
      onchainId: bigint;
      epoch: number;
      root: Hex;
      total: bigint;
      coveredVolume: bigint;
      sigs: Hex[];
    }): Promise<Hex>;
    finalize(onchainId: bigint, epoch: number): Promise<Hex>;
    claim(a: {
      onchainId: bigint;
      epoch: number;
      buyer: string;
      amount: bigint;
      proof: Hex[];
    }): Promise<Hex>;
  };
}

const CHAINS = { [base.id]: base, [baseSepolia.id]: baseSepolia } as const;

export interface BondedChainConfig {
  chainId: number;
  registry: string;
  bondVault: string;
  settlement: string;
  monitorStaking: string;
  disputeCourt: string;
  /** Defaults to the chain's native USDC from the core registry. */
  usdc?: string;
  rpcUrls?: readonly string[];
  /** 0x… key of the relayer wallet (pays gas for roots, finalization and relayed claims). */
  relayerKey?: string;
}

/** The deployment named by a config, with USDC filled in. */
export function bondedDeployment(cfg: BondedChainConfig): BondedDeployment {
  const usdc = cfg.usdc ?? getChain(`eip155:${String(cfg.chainId)}`)?.usdc.address;
  if (!usdc) throw new Error(`No USDC known on chain ${String(cfg.chainId)}`);
  return {
    chainId: cfg.chainId,
    usdc: getAddress(usdc),
    registry: getAddress(cfg.registry),
    bondVault: getAddress(cfg.bondVault),
    monitorStaking: getAddress(cfg.monitorStaking),
    settlement: getAddress(cfg.settlement),
    disputeCourt: getAddress(cfg.disputeCourt),
  };
}

export function viemBondedChain(cfg: BondedChainConfig): BondedChain {
  const chain = CHAINS[cfg.chainId as keyof typeof CHAINS] as
    (typeof CHAINS)[keyof typeof CHAINS] | undefined;
  if (!chain)
    throw new Error(
      `Guarantees run on Base (8453) or Base Sepolia (84532), not ${String(cfg.chainId)}`,
    );
  const d = bondedDeployment(cfg);
  const urls = cfg.rpcUrls ?? [];
  const transport =
    urls.length > 0
      ? fallback(urls.map((u) => http(u, { timeout: 15_000, retryCount: 1 })))
      : http(undefined, { timeout: 15_000, retryCount: 1 });
  const pub = createPublicClient({ chain, transport });
  const reg = { address: d.registry, abi: guaranteeRegistryAbi } as const;

  const out: BondedChain = {
    deployment: d,
    async usdcTransfers(tx) {
      try {
        const r = await pub.getTransactionReceipt({ hash: tx });
        if (r.status !== 'success') return null;
        return parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: r.logs })
          .filter((e) => getAddress(e.address) === d.usdc)
          .map((e) => ({ from: e.args.from, to: e.args.to, value: e.args.value }));
      } catch {
        return null;
      }
    },
    bondOf: (id) =>
      pub.readContract({
        address: d.bondVault,
        abi: bondVaultAbi,
        functionName: 'bondOf',
        args: [id],
      }),
    signerOf: (id) => pub.readContract({ ...reg, functionName: 'signerOf', args: [id] }),
    providerOf: (id) => pub.readContract({ ...reg, functionName: 'providerOf', args: [id] }),
    isPaused: (id) => pub.readContract({ ...reg, functionName: 'isPaused', args: [id] }),
    async maintenanceWindows(id) {
      const n = await pub.readContract({ ...reg, functionName: 'maintenanceCount', args: [id] });
      const out: { start: number; end: number }[] = [];
      // Newest last; a provider rarely has more than a handful, read the latest 20.
      for (let i = n > 20n ? n - 20n : 0n; i < n; i++) {
        const [start, end] = await pub.readContract({
          ...reg,
          functionName: 'maintenanceAt',
          args: [id, i],
        });
        out.push({ start: Number(start) * 1000, end: Number(end) * 1000 });
      }
      return out;
    },
    async getTerms(id) {
      const t = await pub.readContract({ ...reg, functionName: 'getTerms', args: [id] });
      return {
        endpointHash: t.endpointHash,
        uptimeTargetBps: t.uptimeTargetBps,
        p95LatencyMs: t.p95LatencyMs,
        maxErrorRateBps: t.maxErrorRateBps,
        maxSchemaFailBps: t.maxSchemaFailBps,
        payoutMultiple: t.payoutMultiple,
        epochLength: t.epochLength,
        epochCap: t.epochCap,
        minBond: t.minBond,
      };
    },
    async epochState(id, epoch) {
      const s = await pub.readContract({
        address: d.settlement,
        abi: settlementAbi,
        functionName: 'stateOf',
        args: [id, BigInt(epoch)],
      });
      return EPOCH_STATES[s] ?? 'none';
    },
    claimed: (id, epoch, buyer) =>
      pub.readContract({
        address: d.settlement,
        abi: settlementAbi,
        functionName: 'claimed',
        args: [id, BigInt(epoch), getAddress(buyer)],
      }),
    async registeredIn(tx, provider) {
      try {
        const r = await pub.getTransactionReceipt({ hash: tx });
        if (r.status !== 'success') return null;
        const ev = parseEventLogs({
          abi: guaranteeRegistryAbi,
          eventName: 'Registered',
          logs: r.logs,
        }).find(
          (e) =>
            getAddress(e.address) === d.registry &&
            getAddress(e.args.provider) === getAddress(provider),
        );
        return ev ? ev.args.id : null;
      } catch {
        return null;
      }
    },
  };

  if (cfg.relayerKey) {
    const account = privateKeyToAccount(cfg.relayerKey as Hex);
    const wallet = createWalletClient({ account, chain, transport });
    const send = async (hash: Promise<Hex>) => {
      const h = await hash;
      const r = await pub.waitForTransactionReceipt({ hash: h, timeout: 120_000 });
      if (r.status !== 'success') throw new Error(`Transaction ${h} reverted`);
      return h;
    };
    out.writer = {
      address: account.address,
      submitRoot: (a) =>
        send(
          wallet.writeContract({
            address: d.settlement,
            abi: settlementAbi,
            functionName: 'submitEpochRoot',
            args: [a.onchainId, BigInt(a.epoch), a.root, a.total, a.coveredVolume, a.sigs],
          }),
        ),
      finalize: (id, epoch) =>
        send(
          wallet.writeContract({
            address: d.settlement,
            abi: settlementAbi,
            functionName: 'finalize',
            args: [id, BigInt(epoch)],
          }),
        ),
      claim: (a) =>
        send(
          wallet.writeContract({
            address: d.settlement,
            abi: settlementAbi,
            functionName: 'claim',
            args: [a.onchainId, BigInt(a.epoch), getAddress(a.buyer), a.amount, a.proof],
          }),
        ),
    };
  }
  return out;
}
