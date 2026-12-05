import { describe, expect, it } from 'vitest';
import { microsToUsd, tokenCostMicros, usdToMicros, withMarkupCeil } from './money.js';

describe('money', () => {
  it('parses USD decimals exactly', () => {
    expect(usdToMicros('0.32')).toBe(320_000n);
    expect(usdToMicros('30')).toBe(30_000_000n);
    expect(usdToMicros('0.000001')).toBe(1n);
    expect(usdToMicros('1.1')).toBe(1_100_000n);
  });

  it.each(['-1', '1e3', '0.0000001', '', 'abc', '1.'])('rejects %j', (bad) => {
    expect(() => usdToMicros(bad)).toThrow();
  });

  it('formats micros back to USD', () => {
    expect(microsToUsd(320_000n)).toBe('0.32');
    expect(microsToUsd(30_000_000n)).toBe('30');
    expect(microsToUsd(1n)).toBe('0.000001');
    expect(microsToUsd(-1_500_000n)).toBe('-1.5');
  });

  it('round-trips without float error (0.1 + 0.2 problem)', () => {
    expect(usdToMicros('0.1') + usdToMicros('0.2')).toBe(usdToMicros('0.3'));
  });

  it('applies markup rounding up', () => {
    expect(withMarkupCeil(320_000n, 20)).toBe(384_000n);
    expect(withMarkupCeil(1n, 5)).toBe(2n);
    expect(withMarkupCeil(100n, 0)).toBe(100n);
    expect(() => withMarkupCeil(1n, -1)).toThrow();
    expect(() => withMarkupCeil(1n, 1.5)).toThrow();
  });

  it('computes token cost rounding up', () => {
    expect(tokenCostMicros(1_000_000, 320_000n)).toBe(320_000n);
    expect(tokenCostMicros(1, 320_000n)).toBe(1n);
    expect(tokenCostMicros(0, 320_000n)).toBe(0n);
    expect(() => tokenCostMicros(-1, 1n)).toThrow();
  });
});
