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
      account: {
        network: 'regtest',
        account: 0,
        path: "m/86'/1'/0'",
        p2mrPath: "m/360'/1'/0'",
      },
    });
    expect(Object.keys(account)).toEqual(['network', 'account', 'path', 'p2mrPath']);
    expect(JSON.stringify(Object.entries(account))).not.toMatch(/prv|privateKey|seed/i);
  });

  it('cannot derive or sign after wipe()', () => {
    const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
    expect(account.wiped).toBe(false);
    account.wipe();
    account.wipe(); // idempotent
    expect(account.wiped).toBe(true);
    expect(() => account.address(RECEIVE, 0)).toThrow(/locked/);
    expect(() => account.address(RECEIVE, 0, 'p2mr')).toThrow(/locked/);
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

  it('derives P2MR addresses on their own branch', () => {
    const account = WalletAccount.fromMnemonic(MNEMONIC, 'mainnet');
    const p = account.address(RECEIVE, 0, 'p2mr');
    const t = account.address(RECEIVE, 0);
    expect(p.type).toBe('p2mr');
    expect(t.type).toBe('taproot');
    expect(p.path).toBe("m/360'/808276'/0'/0/0");
    expect(p.address).toMatch(/^prl1z/);
    expect(p.scriptHex).toMatch(/^5220[0-9a-f]{64}$/);
    // A different key from the Taproot one, so it is never published as a Taproot address.
    expect(p.internalKey).not.toBe(t.internalKey);
    expect(p.address).toBe(account.address(RECEIVE, 0, 'p2mr').address);
    expect(account.address(CHANGE, 7, 'p2mr').path).toBe("m/360'/808276'/0'/1/7");
    expect(() => account.address(RECEIVE, 0, 'segwit' as 'p2mr')).toThrow(/address type/);
  });
});
