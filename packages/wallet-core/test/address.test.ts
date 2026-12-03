import { bech32, bech32m, hex } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  WalletError,
  addressToScript,
  checkAddress,
  encodeAddress,
  scriptToAddress,
} from '../src/index.js';

const OYSTER_0 = 'rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55';
const MAIN_0 = 'prl1pr6yuq8u2r95wjzzgpdy8cpnncpl7l8zgy6x5q0367pnc53s2famqg7pt74';
const prog = new Uint8Array(32).fill(7);
const make = (hrp: string, version: number, p = prog, enc = bech32m) =>
  enc.encode(hrp, [version, ...enc.toWords(p)]);
const problem = (input: string, net: Parameters<typeof checkAddress>[1] = 'mainnet') => {
  const c = checkAddress(input, net);
  return c.ok ? 'ok' : c.problem;
};

describe('checkAddress', () => {
  it('accepts Taproot and P2MR, any case, and normalises to lower case', () => {
    const c = checkAddress(` ${MAIN_0.toUpperCase()} `, 'mainnet');
    expect(c).toMatchObject({ ok: true, address: MAIN_0, witnessVersion: 1 });
    expect(c.ok && hex.encode(c.script)).toBe(
      '51201e89c01f8a1968e908480b487c0673c07fef9c48268d403e3af0678a460a4f76',
    );
    const p2mr = checkAddress(make('prl', 2), 'mainnet');
    expect(p2mr).toMatchObject({ ok: true, witnessVersion: 2 });
    expect(p2mr.ok && hex.encode(p2mr.script)).toBe(`5220${'07'.repeat(32)}`);
    expect(problem(OYSTER_0, 'regtest')).toBe('ok');
    expect(problem(make('tprl', 1), 'testnet')).toBe('ok');
    expect(problem(make('tprl', 1), 'testnet2')).toBe('ok');
  });

  it('names common wrong formats (mistake-proofing rule 1) without echoing input', () => {
    const eth = checkAddress('0x52908400098527886E0F7030069857D2E4169EE7', 'mainnet');
    expect(eth).toEqual({
      ok: false,
      problem: 'ethereum',
      message:
        'This looks like an Ethereum address (0x…). Pearl uses addresses starting with prl1…',
    });
    expect(problem('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')).toBe(
      'bitcoin',
    );
    expect(problem('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe('bitcoin');
    expect(problem('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2')).toBe('bitcoin');
    expect(problem('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBe('bitcoin');
    expect(problem('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')).toBe('tron');
    expect(problem('7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV')).toBe('solana');
    expect(problem('')).toBe('empty');
    expect(problem('hello')).toBe('not_pearl');
    const msg = checkAddress(
      'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
      'regtest',
    );
    expect(!msg.ok && msg.message).toBe(
      'This looks like a Bitcoin address. Pearl uses addresses starting with rprl1…',
    );
  });

  it('rejects the wrong Pearl network (mistake-proofing rule 7)', () => {
    expect(checkAddress(MAIN_0, 'testnet')).toEqual({
      ok: false,
      problem: 'wrong_network',
      message: 'This is a Pearl mainnet address; this wallet is on testnet.',
    });
    const c = checkAddress(OYSTER_0, 'mainnet');
    expect(c).toMatchObject({ problem: 'wrong_network' });
    expect(!c.ok && c.message).toBe(
      'This is a Pearl test-network address; this wallet is on mainnet.',
    );
  });

  it('rejects typos, mixed case, other witness versions and lengths', () => {
    expect(problem(`${MAIN_0.slice(0, -1)}q`)).toBe('bad_checksum');
    expect(problem(`prl1P${MAIN_0.slice(5)}`)).toBe('mixed_case');
    expect(problem(make('prl', 0, new Uint8Array(20), bech32))).toBe('bad_checksum');
    expect(problem(make('prl', 0))).toBe('unsupported_version');
    expect(problem(make('prl', 3))).toBe('unsupported_version');
    expect(problem(make('prl', 1, new Uint8Array(20)))).toBe('bad_length');
  });
});

describe('scripts and encoding', () => {
  it('round-trips address ↔ script', () => {
    expect(scriptToAddress(addressToScript(MAIN_0, 'mainnet'), 'mainnet')).toBe(MAIN_0);
    const p2mr = make('rprl', 2);
    expect(scriptToAddress(hex.encode(addressToScript(p2mr, 'regtest')), 'regtest')).toBe(p2mr);
    expect(encodeAddress(2, prog, 'regtest')).toBe(p2mr);
  });

  it('returns null for scripts that are not v1/v2 outputs', () => {
    expect(scriptToAddress('0014' + '00'.repeat(20), 'mainnet')).toBeNull(); // v0
    expect(scriptToAddress('5320' + '00'.repeat(32), 'mainnet')).toBeNull(); // v3
    expect(scriptToAddress('5121' + '00'.repeat(32), 'mainnet')).toBeNull(); // wrong push
    expect(scriptToAddress('6a', 'mainnet')).toBeNull(); // OP_RETURN
  });

  it('throws structured errors', () => {
    expect(() => addressToScript('0xdead', 'mainnet')).toThrow(WalletError);
    expect(() => encodeAddress(1, new Uint8Array(20), 'mainnet')).toThrow(/32 bytes/);
  });
});
