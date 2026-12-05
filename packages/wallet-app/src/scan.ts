import type { AddressType, Chain, DerivedAddress } from '@nacre/wallet-core';
import type { ChainTx, ChainUtxo, WalletFetch } from './chain.js';

/**
 * Finds the wallet's coins and history the way BIP-44 wallets (and Pearl's own) do: derive
 * addresses in batches and stop after a run of GAP_LIMIT unused ones, per chain.
 *
 * Four chains are scanned: receive and change for P2MR (quantum-resistant at rest, where new
 * coins go) and for Taproot (Pearl's own wallet format, where older coins and coins from a
 * phrase made in Pearl's wallet sit).
 */
export const GAP_LIMIT = 20;

/** The API accepts at most 200 addresses per request. */
export const MAX_ADDRESSES_PER_REQUEST = 200;

export function chunk<T>(items: readonly T[], size = MAX_ADDRESSES_PER_REQUEST): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface AddressSource {
  address(chain: Chain, index: number, type: AddressType): DerivedAddress;
}

export interface WalletSnapshot {
  /** Every derived address up to and including the next unused one, per chain. */
  addresses: DerivedAddress[];
  /** Where new payments should go: the next unused P2MR receive address. */
  nextReceive: DerivedAddress;
  /** Where change goes: the next unused P2MR change address. */
  nextChange: DerivedAddress;
  /** The next unused Taproot receive address, for senders that can't pay P2MR. */
  nextTaprootReceive: DerivedAddress;
  utxos: (ChainUtxo & { chain: Chain; index: number })[];
  history: ChainTx[];
  confirmedGrains: bigint;
  pendingGrains: bigint;
  /** Confirmed + pending, excluding immature mining rewards. */
  spendableGrains: bigint;
}

async function scanChain(
  source: AddressSource,
  chain: Chain,
  type: AddressType,
  fetch: WalletFetch,
) {
  const derived: DerivedAddress[] = [];
  let lastUsed = -1;
  for (let start = 0; ; start += GAP_LIMIT) {
    const batch = Array.from({ length: GAP_LIMIT }, (_, i) =>
      source.address(chain, start + i, type),
    );
    derived.push(...batch);
    const { used } = await fetch<{ used: string[] }>('/wallet/used-addresses', {
      addresses: batch.map((a) => a.address),
    });
    const usedSet = new Set(used);
    const hits = batch.filter((a) => usedSet.has(a.address));
    if (hits.length === 0) break;
    lastUsed = Math.max(...hits.map((a) => a.index));
  }
  return { known: derived.slice(0, lastUsed + 2), next: derived[lastUsed + 1] as DerivedAddress };
}

export async function scanWallet(
  source: AddressSource,
  fetch: WalletFetch,
): Promise<WalletSnapshot> {
  const [receive, change, taprootReceive, taprootChange] = await Promise.all([
    scanChain(source, 0, 'p2mr', fetch),
    scanChain(source, 1, 'p2mr', fetch),
    scanChain(source, 0, 'taproot', fetch),
    scanChain(source, 1, 'taproot', fetch),
  ]);
  const addresses = [
    ...receive.known,
    ...change.known,
    ...taprootReceive.known,
    ...taprootChange.known,
  ];
  const byAddress = new Map(addresses.map((a) => [a.address, a]));

  const utxos: WalletSnapshot['utxos'] = [];
  const txs = new Map<string, ChainTx>();
  for (const part of chunk(addresses.map((a) => a.address))) {
    const [u, h] = await Promise.all([
      fetch<{ utxos: ChainUtxo[] }>('/wallet/utxos', { addresses: part }),
      fetch<{ transactions: ChainTx[] }>('/wallet/history', { addresses: part, limit: 500 }),
    ]);
    for (const x of u.utxos) {
      const a = byAddress.get(x.address);
      if (a) utxos.push({ ...x, chain: a.chain, index: a.index });
    }
    // A transaction touching addresses in two chunks appears twice: add the halves.
    for (const t of h.transactions) {
      const prev = txs.get(t.txid);
      if (!prev) {
        txs.set(t.txid, t);
        continue;
      }
      const received = BigInt(prev.receivedGrains) + BigInt(t.receivedGrains);
      const sent = BigInt(prev.sentGrains) + BigInt(t.sentGrains);
      txs.set(t.txid, {
        ...prev,
        receivedGrains: received.toString(),
        sentGrains: sent.toString(),
        netGrains: (received - sent).toString(),
      });
    }
  }
  const history = [...txs.values()].sort((a, b) =>
    a.height === b.height
      ? a.txid < b.txid
        ? -1
        : 1
      : a.height === null
        ? -1
        : b.height === null
          ? 1
          : b.height - a.height,
  );
  const sum = (xs: ChainUtxo[]) => xs.reduce((s, x) => s + BigInt(x.valueGrains), 0n);
  return {
    addresses,
    nextReceive: receive.next,
    nextChange: change.next,
    nextTaprootReceive: taprootReceive.next,
    utxos,
    history,
    confirmedGrains: sum(utxos.filter((x) => x.confirmations > 0)),
    pendingGrains: sum(utxos.filter((x) => x.confirmations === 0)),
    spendableGrains: sum(utxos.filter((x) => x.spendable)),
  };
}
