import { describe, expect, it } from 'vitest';
import { GRAINS_PER_PRL, MAX_GRAINS, WalletError, formatPrl, parsePrl } from '../src/index.js';

describe('amounts', () => {
  it('parses PRL strings to exact grains', () => {
    expect(parsePrl('1')).toBe(GRAINS_PER_PRL);
    expect(parsePrl(' 0.5 ')).toBe(50_000_000n);
    expect(parsePrl('0.00000001')).toBe(1n);
    expect(parsePrl('20999999999.99999999')).toBe(2_099_999_999_999_999_999n);
    expect(parsePrl('21000000000')).toBe(MAX_GRAINS);
    // A float would get these wrong.
    expect(parsePrl('0.1') + parsePrl('0.2')).toBe(parsePrl('0.3'));
  });

  it('rejects anything ambiguous or out of range', () => {
    for (const bad of [
      '',
      '-1',
      '+1',
      '1e8',
      '1.',
      '.5',
      '1,000',
      '1.123456789',
      'abc',
      '0x10',
      '21000000000.00000001',
      '999999999999',
    ]) {
      expect(() => parsePrl(bad), bad).toThrow(WalletError);
    }
  });

  it('formats grains without trailing zeros', () => {
    expect(formatPrl(150_000_000n)).toBe('1.5');
    expect(formatPrl(1n)).toBe('0.00000001');
    expect(formatPrl(0n)).toBe('0');
    expect(formatPrl(-250_000_000n)).toBe('-2.5');
    expect(formatPrl(MAX_GRAINS)).toBe('21000000000');
  });

  it('round-trips every amount exactly (property test)', () => {
    let seed = 0x2545f491n;
    for (let i = 0; i < 5000; i++) {
      // xorshift64, deterministic
      seed ^= (seed << 13n) & 0xffffffffffffffffn;
      seed ^= seed >> 7n;
      seed ^= (seed << 17n) & 0xffffffffffffffffn;
      const grains = seed % (MAX_GRAINS + 1n);
      expect(parsePrl(formatPrl(grains))).toBe(grains);
    }
  });
});
