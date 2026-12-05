import { WalletAccount, type AddressType } from '@nacre/wallet-core';
import { describe, expect, it } from 'vitest';
import type { ChainTx, ChainUtxo, WalletFetch } from './chain.js';
import { GAP_LIMIT, scanWallet } from './scan.js';

const account = WalletAccount.fromMnemonic(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'regtest',
);
const addr = (chain: 0 | 1, i: number, type: AddressType = 'p2mr') =>
  account.address(chain, i, type).address;

function utxo(address: string, value: number, confirmations: number, spendable = true): ChainUtxo {
  return {
    txid: `${address.slice(-6)}${String(value)}`.padEnd(64, '0'),
    vout: 0,
    address,
    valueGrains: String(value),
    scriptHex: '',
    height: confirmations ? 100 : null,
    confirmations,
    coinbase: !spendable,
    spendable,
  };
}

function tx(txid: string, height: number | null, received: number, sent: number): ChainTx {
  return {
    txid,
    height,
    time: null,
    confirmations: height === null ? 0 : 1,
    receivedGrains: String(received),
    sentGrains: String(sent),
    netGrains: String(received - sent),
  };
}

/** A fake API: `used` addresses, utxos and per-address history. */
function fakeApi(used: string[], utxos: ChainUtxo[], history: Record<string, ChainTx[]>) {
  const calls: { path: string; count: number }[] = [];
  const fetch: WalletFetch = <T>(path: string, body?: unknown) => {
    const { addresses } = body as { addresses: string[] };
    calls.push({ path, count: addresses.length });
    if (addresses.length > 200) throw new Error('too many addresses');
    const set = new Set(addresses);
    if (path === '/wallet/used-addresses')
      return Promise.resolve({ used: used.filter((a) => set.has(a)) } as T);
    if (path === '/wallet/utxos')
      return Promise.resolve({ utxos: utxos.filter((u) => set.has(u.address)) } as T);
    const txs = addresses.flatMap((a) => history[a] ?? []);
    return Promise.resolve({ transactions: txs } as T);
  };
  return { fetch, calls };
}

describe('scanWallet', () => {
  it('handles an empty wallet: next addresses are index 0', async () => {
    const { fetch, calls } = fakeApi([], [], {});
    const s = await scanWallet(account, fetch);
    expect(s.nextReceive.address).toBe(addr(0, 0));
    expect(s.nextChange.address).toBe(addr(1, 0));
    expect(s.nextReceive.address).toMatch(/^rprl1z/); // P2MR: quantum-resistant at rest
    expect(s.nextTaprootReceive.address).toBe(addr(0, 0, 'taproot'));
    expect(s.addresses).toHaveLength(4);
    expect(s.confirmedGrains + s.pendingGrains + s.spendableGrains).toBe(0n);
    expect(calls.filter((c) => c.path === '/wallet/used-addresses')).toHaveLength(4);
  });

  it('follows used addresses past a gap and stops after GAP_LIMIT unused ones', async () => {
    const used = [addr(0, 0), addr(0, 5), addr(0, GAP_LIMIT + 3), addr(1, 0)];
    const { fetch } = fakeApi(used, [], {});
    const s = await scanWallet(account, fetch);
    expect(s.nextReceive.index).toBe(GAP_LIMIT + 4);
    expect(s.nextChange.index).toBe(1);
    expect(s.addresses).toHaveLength(GAP_LIMIT + 5 + 2 + 2);
  });

  it('sums balances by kind and tags utxos with their derivation', async () => {
    const used = [addr(0, 0), addr(0, 1), addr(1, 0)];
    const utxos = [
      utxo(addr(0, 0), 500, 3),
      utxo(addr(0, 1), 70, 0),
      utxo(addr(1, 0), 9, 101, false),
    ];
    const s = await scanWallet(account, fakeApi(used, utxos, {}).fetch);
    expect(s.confirmedGrains).toBe(509n);
    expect(s.pendingGrains).toBe(70n);
    expect(s.spendableGrains).toBe(570n);
    expect(s.utxos.map((u) => [u.chain, u.index])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
  });

  it('still finds coins on Taproot addresses (Pearl-wallet phrases, older Nacre wallets)', async () => {
    const used = [addr(0, 0, 'taproot'), addr(1, 3, 'taproot')];
    const utxos = [utxo(addr(0, 0, 'taproot'), 800, 2), utxo(addr(1, 3, 'taproot'), 40, 1)];
    const s = await scanWallet(account, fakeApi(used, utxos, {}).fetch);
    expect(s.spendableGrains).toBe(840n);
    expect(s.utxos.map((u) => [u.chain, u.index])).toEqual([
      [0, 0],
      [1, 3],
    ]);
    expect(s.nextTaprootReceive.index).toBe(1);
    expect(s.nextReceive.index).toBe(0);
  });

  it('orders history newest first with pending on top, merging halves of one transaction', async () => {
    const used = Array.from({ length: 230 }, (_, i) => addr(0, i));
    const history = {
      [addr(0, 0)]: [tx('a'.repeat(64), 10, 0, 100)],
      [addr(0, 229)]: [tx('a'.repeat(64), 10, 40, 0)], // same tx, other request chunk
      [addr(0, 1)]: [tx('b'.repeat(64), 20, 5, 0), tx('c'.repeat(64), 20, 6, 0)],
      [addr(0, 2)]: [tx('d'.repeat(64), null, 7, 0)],
    };
    const { fetch, calls } = fakeApi(used, [], history);
    const s = await scanWallet(account, fetch);
    expect(calls.filter((c) => c.path === '/wallet/history').map((c) => c.count)).toEqual([
      200,
      34, // 231 P2MR receive + 1 P2MR change + 1 + 1 Taproot
    ]);
    expect(s.history.map((t) => t.txid[0])).toEqual(['d', 'b', 'c', 'a']);
    expect(s.history[3]).toMatchObject({
      receivedGrains: '40',
      sentGrains: '100',
      netGrains: '-60',
    });
  }, 20_000); // derives 230+ addresses: slow on shared CI runners
});
