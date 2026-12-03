import { describe, expect, it } from 'vitest';
import { grainsToPrl, parseRpcJson, prlToGrains } from './amount.js';

describe('PRL amounts', () => {
  it('converts pearld decimal amounts to grains exactly', () => {
    expect(prlToGrains('12.34500000')).toBe(1_234_500_000n);
    expect(prlToGrains('0.00000001')).toBe(1n);
    expect(prlToGrains('-0.5')).toBe(-50_000_000n);
    expect(prlToGrains(50)).toBe(5_000_000_000n);
    // Beyond float precision (2^53 grains ≈ 90M PRL): still exact.
    expect(prlToGrains('20999999999.99999999')).toBe(2_099_999_999_999_999_999n);
  });

  it('rejects inexact input', () => {
    for (const bad of ['1.123456789', 'abc', '1e8', '', '.5']) {
      expect(() => prlToGrains(bad)).toThrow();
    }
    expect(() => prlToGrains(0.1)).toThrow(/Inexact/);
  });

  it('formats grains', () => {
    expect(grainsToPrl(1_234_500_000n)).toBe('12.345');
    expect(grainsToPrl(1n)).toBe('0.00000001');
    expect(grainsToPrl(-50_000_000n)).toBe('-0.5');
    expect(grainsToPrl(0n)).toBe('0');
  });
});

describe('parseRpcJson', () => {
  it('keeps decimals that round to an integer as a double exact', () => {
    // As a float this is 21000000000 — one grain off. Must stay as text.
    const v = parseRpcJson('{"value":20999999999.99999999}') as { value: string };
    expect(v.value).toBe('20999999999.99999999');
    expect(prlToGrains(v.value)).toBe(2_099_999_999_999_999_999n);
  });

  it('keeps decimal numbers as exact source text and integers as numbers', () => {
    const v = parseRpcJson(
      '{"result":{"vout":[{"value":90071992.54740993,"n":0},{"value":12.00000000,"n":1}],"height":120}}',
    ) as { result: { vout: { value: string | number; n: number }[]; height: number } };
    expect(v.result.vout[0]?.value).toBe('90071992.54740993');
    expect(prlToGrains(v.result.vout[0]?.value ?? 0)).toBe(9_007_199_254_740_993n);
    expect(v.result.vout[1]?.value).toBe('12.00000000'); // a decimal literal stays text
    expect(v.result.height).toBe(120);
  });
});
