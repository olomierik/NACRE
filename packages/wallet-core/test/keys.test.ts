import { describe, expect, it } from 'vitest';
import { CHANGE, RECEIVE, WalletAccount, WalletError, mnemonicToSeed } from '../src/index.js';

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('WalletAccount', () => {
  it('derives other accounts on their own path', () => {
    const a1 = WalletAccount.fromSeed(mnemonicToSeed(MNEMONIC), 'mainnet', 1);
    expect(a1.path).toBe("m/86'/808276'/1'");
    expect(a1.address(RECEIVE, 0).path).toBe("m/86'/808276'/1'/0/0");
    expect(a1.address(RECEIVE, 0).address).not.toBe(
      WalletAccount.fromMnemonic(MNEMONIC, 'mainnet').address(RECEIVE, 0).address,
    );
  });

  it('never exposes key material when serialised or inspected', () => {
    const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
    const json = JSON.stringify({ account });
    expect(JSON.parse(json)).toEqual({
      account: { network: 'regtest', account: 0, path: "m/86'/1'/0'" },
    });
    expect(Object.keys(account)).toEqual(['network', 'account', 'path']);
    expect(JSON.stringify(Object.entries(account))).not.toMatch(/prv|privateKey|seed/i);
  });

  it('cannot derive or sign after wipe()', () => {
    const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
    expect(account.wiped).toBe(false);
    account.wipe();
    account.wipe(); // idempotent
    expect(account.wiped).toBe(true);
    expect(() => account.address(RECEIVE, 0)).toThrow(/locked/);
  });

  it('validates paths', () => {
    const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
    expect(() => account.address(2 as typeof CHANGE, 0)).toThrow(WalletError);
    expect(() => account.address(RECEIVE, -1)).toThrow(/index/);
    expect(() => account.address(RECEIVE, 2 ** 31)).toThrow(/index/);
    expect(() => account.address(RECEIVE, 1.5)).toThrow(/index/);
    expect(account.address(CHANGE, 2 ** 31 - 1).index).toBe(2 ** 31 - 1);
    expect(() => WalletAccount.fromSeed(mnemonicToSeed(MNEMONIC), 'regtest', -1)).toThrow(
      /account/,
    );
    expect(() => WalletAccount.fromMnemonic('not a phrase', 'regtest')).toThrow(/recovery phrase/);
  });
});
