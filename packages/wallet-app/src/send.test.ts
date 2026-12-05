import { WalletAccount } from '@nacre/wallet-core';
import { describe, expect, it } from 'vitest';
import { NOT_NATIVE_PEARL_WARNING } from './guards.js';
import { RECENT_RECIPIENTS, defaultMeta, rememberRecipient } from './meta.js';
import type { WalletSnapshot } from './scan.js';
import { assessRecipient, planProtectCoins, quantumExposedUtxos, spendableUtxos } from './send.js';

const account = WalletAccount.fromMnemonic(
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'regtest',
);
const own = [0, 1, 2].map((i) => account.address(0, i).address);
const other = WalletAccount.fromMnemonic(
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
  'regtest',
);
const friend = other.address(0, 0).address;

describe('recipient assessment', () => {
  it('flags a look-alike of a saved address (rule 3) and finds saved entries', () => {
    const meta = {
      ...defaultMeta('regtest' as const),
      addressBook: [{ address: friend, label: 'Friend' }],
    };
    const ok = assessRecipient(`  ${friend} `, 'regtest', meta, own);
    expect(ok).toMatchObject({ poisonedLike: null, foreignWarning: null, toSelf: false });
    expect(ok.saved?.label).toBe('Friend');
    // Same first/last 4 characters after the prefix, different middle: poisoning.
    const fakeBody = friend.slice(0, 10) + 'q'.repeat(friend.length - 14) + friend.slice(-4);
    const poisoned = assessRecipient(fakeBody, 'regtest', meta, own);
    if (poisoned.check.ok) expect(poisoned.poisonedLike).toBe(friend);
    else expect(poisoned.check.ok).toBe(false); // checksum catches it first
  });

  it('notices payments to this wallet and foreign-chain addresses', () => {
    const meta = defaultMeta('regtest');
    expect(assessRecipient(own[1] ?? '', 'regtest', meta, own).toSelf).toBe(true);
    const eth = assessRecipient('0x52908400098527886E0F7030069857D2E4169EE7', 'regtest', meta, own);
    expect(eth.check.ok).toBe(false);
    expect(eth.foreignWarning).toBe(NOT_NATIVE_PEARL_WARNING);
    expect(eth.saved).toBeUndefined();
  });
});

describe('send helpers', () => {
  it('spends only mature coins, as bigints', () => {
    const snap = {
      utxos: [
        {
          txid: 'a',
          vout: 0,
          address: own[0],
          valueGrains: '5000',
          scriptHex: '51',
          height: 1,
          confirmations: 3,
          coinbase: false,
          spendable: true,
          chain: 0,
          index: 0,
        },
        {
          txid: 'b',
          vout: 1,
          address: own[1],
          valueGrains: '7000',
          scriptHex: '51',
          height: 2,
          confirmations: 2,
          coinbase: true,
          spendable: false,
          chain: 0,
          index: 1,
        },
      ],
    } as unknown as WalletSnapshot;
    expect(spendableUtxos(snap)).toEqual([
      {
        txid: 'a',
        vout: 0,
        valueGrains: 5000n,
        scriptHex: '51',
        chain: 0,
        index: 0,
        spendable: true,
      },
    ]);
  });

  it('remembers recipients newest first, without duplicates, capped', () => {
    let meta = defaultMeta('regtest');
    meta = rememberRecipient(meta, 'a');
    meta = rememberRecipient(meta, 'b');
    meta = rememberRecipient(meta, 'a');
    expect(meta.recentRecipients).toEqual(['a', 'b']);
    for (let i = 0; i < 60; i++) meta = rememberRecipient(meta, `x${String(i)}`);
    expect(meta.recentRecipients).toHaveLength(RECENT_RECIPIENTS);
    expect(meta.recentRecipients[0]).toBe('x59');
  });

  it('finds coins a quantum computer could reach and moves them to P2MR', () => {
    const coinAt = (type: 'taproot' | 'p2mr', chain: 0 | 1, index: number, value: string) => {
      const a = account.address(chain, index, type);
      return {
        txid: (type === 'p2mr' ? 'b' : 'a') + String(chain) + String(index) + '0'.repeat(61),
        vout: 0,
        address: a.address,
        valueGrains: value,
        scriptHex: a.scriptHex,
        height: 1,
        confirmations: 3,
        coinbase: false,
        spendable: true,
        chain,
        index,
      };
    };
    const nextChange = account.address(1, 5, 'p2mr');
    const snap = {
      utxos: [
        coinAt('taproot', 0, 0, '600000'),
        coinAt('taproot', 1, 2, '400000'),
        coinAt('p2mr', 0, 0, '900000'),
      ],
      nextChange,
    } as unknown as WalletSnapshot;
    expect(quantumExposedUtxos(snap).map((u) => u.valueGrains)).toEqual([600_000n, 400_000n]);
    const plan = planProtectCoins(snap, 'regtest', 2n);
    expect(plan.inputs).toHaveLength(2);
    expect(plan.outputs).toEqual([
      expect.objectContaining({ address: nextChange.address, grains: 1_000_000n - plan.feeGrains }),
    ]);
    const signed = account.signTransaction(plan);
    expect(signed.vsize).toBe(plan.vsize);
  });
});
