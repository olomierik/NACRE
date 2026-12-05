import { describe, expect, it } from 'vitest';
import { microsToUsd, parseUsdToMicros } from './money.js';

describe('parseUsdToMicros', () => {
  it('parses exact decimal dollars', () => {
    expect(parseUsdToMicros('0.28')).toBe(280_000n);
    expect(parseUsdToMicros('12')).toBe(12_000_000n);
    expect(parseUsdToMicros(' 0.000001 ')).toBe(1n);
    expect(parseUsdToMicros('999999999999.999999')).toBe(999_999_999_999_999_999n);
  });
  it('rejects negatives, too many decimals and junk', () => {
    for (const bad of ['', '-1', '1.2345678', '1e3', '.5', '1,000', 'abc', '1.']) {
      expect(parseUsdToMicros(bad)).toBeNull();
    }
  });
});

describe('microsToUsd', () => {
  it('round-trips', () => {
    for (const s of ['0', '0.28', '12', '0.000001', '2.1']) {
      expect(microsToUsd(parseUsdToMicros(s) ?? -1n)).toBe(s);
    }
    expect(microsToUsd(-1_500n)).toBe('-0.0015');
  });
});
