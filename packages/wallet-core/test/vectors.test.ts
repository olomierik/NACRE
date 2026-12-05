import { hex } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { CHANGE, RECEIVE, WalletAccount, mnemonicToSeed, type PearlNetwork } from '../src/index.js';
import bip86 from './vectors/pearl-bip86.json' with { type: 'json' };
import oyster from './vectors/oyster-regtest.json' with { type: 'json' };

/** Official-wallet compatibility: a phrase must restore the same addresses in Pearl's app. */
describe('test vectors from Pearl’s own code', () => {
  it('covers every network and 12- and 24-word phrases', () => {
    expect(new Set(bip86.vectors.map((v) => v.network))).toEqual(
      new Set(['mainnet', 'testnet', 'testnet2', 'regtest']),
    );
    expect(new Set(bip86.vectors.map((v) => v.mnemonic.split(' ').length))).toEqual(
      new Set([12, 24]),
    );
  });

  for (const v of bip86.vectors) {
    it(`${v.network}: ${v.mnemonic.split(' ').slice(0, 2).join(' ')}… (${String(v.mnemonic.split(' ').length)} words)`, () => {
      expect(hex.encode(mnemonicToSeed(v.mnemonic))).toBe(v.seedHex);
      const account = WalletAccount.fromMnemonic(v.mnemonic, v.network as PearlNetwork);
      expect(account.path).toBe(`m/86'/${String(v.coinType)}'/0'`);
      for (const a of v.addresses) {
        expect(account.address(a.chain as 0 | 1, a.index)).toEqual({
          network: v.network,
          path: a.path,
          chain: a.chain,
          index: a.index,
          type: 'taproot',
          address: a.address,
          internalKey: a.internalKey,
          scriptHex: a.scriptHex,
        });
      }
    });
  }

  it('matches addresses handed out by the running official wallet (oyster)', () => {
    const account = WalletAccount.fromMnemonic(oyster.mnemonic, 'regtest');
    oyster.receive.forEach((addr, i) => {
      expect(account.address(RECEIVE, i).address).toBe(addr);
    });
    oyster.change.forEach((addr, i) => {
      expect(account.address(CHANGE, i).address).toBe(addr);
    });
  });
});
