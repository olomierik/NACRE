import { describe, expect, it } from 'vitest';
import {
  atomicToMicros,
  formatUsd,
  microsToAtomic,
  microsToDecimal,
  parseUsd,
  requirementToMicros,
} from '../src/index.js';

describe('parseUsd', () => {
  it.each([
    ['$0.01', 10_000n],
    ['0.01', 10_000n],
    ['12', 12_000_000n],
    ['$ 1.5', 1_500_000n],
    ['0.000001', 1n],
  ])('%s', (input, micros) => {
    expect(parseUsd(input)).toBe(micros);
  });

  it('accepts numbers without float noise', () => {
    expect(parseUsd(0.1)).toBe(100_000n);
    expect(parseUsd(0.29)).toBe(290_000n);
    expect(parseUsd(5)).toBe(5_000_000n);
  });

  it.each(['-1', '0.0000001', 'abc', '', '1.2.3', '$'])('rejects %j', (input) => {
    expect(() => parseUsd(input)).toThrow();
  });

  it('rejects negative and non-finite numbers', () => {
    expect(() => parseUsd(-1)).toThrow();
    expect(() => parseUsd(Number.NaN)).toThrow();
    expect(() => parseUsd(0.00000012)).toThrow();
  });
});

describe('formatting', () => {
  it('formats with 2..6 decimals', () => {
    expect(formatUsd(10_000n)).toBe('$0.01');
    expect(formatUsd(123n)).toBe('$0.000123');
    expect(formatUsd(1_234_500_000n)).toBe('$1,234.50');
    expect(formatUsd(-10_000n, { symbol: false })).toBe('-0.01');
    expect(microsToDecimal(1_500_000n)).toBe('1.5');
    expect(microsToDecimal(2_000_000n)).toBe('2');
  });
});

describe('asset conversion', () => {
  it('normalizes decimals, rounding up', () => {
    expect(atomicToMicros(1_000_000n, 6)).toBe(1_000_000n);
    expect(atomicToMicros(1n, 18)).toBe(1n);
    expect(atomicToMicros(10n ** 18n, 18)).toBe(1_000_000n);
    expect(atomicToMicros(5n, 2)).toBe(50_000n);
    expect(microsToAtomic(1_000_000n, 18)).toBe(10n ** 18n);
    expect(microsToAtomic(1n, 2)).toBe(1n);
    expect(microsToAtomic(7n, 6)).toBe(7n);
  });

  it('values known USDC only', () => {
    expect(
      requirementToMicros({
        network: 'eip155:84532',
        asset: '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
        amount: '10000',
      }),
    ).toBe(10_000n);
    expect(
      requirementToMicros({ network: 'eip155:84532', asset: '0xdead', amount: '1' }),
    ).toBeUndefined();
    expect(
      requirementToMicros({
        network: 'eip155:84532',
        asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        amount: '1e5',
      }),
    ).toBeUndefined();
  });
});
