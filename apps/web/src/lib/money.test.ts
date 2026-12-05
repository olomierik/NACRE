import { describe, expect, it } from 'vitest';
import {
  formatCents,
  formatMicros,
  microsToGrains,
  parseDollarsToCents,
  parseUsdToMicros,
} from './money';

describe('formatMicros', () => {
  it('formats dollars and cents without floats', () => {
    expect(formatMicros('0')).toBe('$0.00');
    expect(formatMicros('12500000')).toBe('$12.50');
    expect(formatMicros(1_234_567_890_000n)).toBe('$1,234,567.89');
    expect(formatMicros('9007199254740993000000')).toBe('$9,007,199,254,740,993.00');
  });
  it('keeps sub-cent precision and signs', () => {
    expect(formatMicros('-125')).toBe('-$0.000125');
    expect(formatMicros('250000', { signed: true })).toBe('+$0.25');
    expect(formatMicros('-250000', { signed: true })).toBe('-$0.25');
    expect(formatMicros('0', { signed: true })).toBe('$0.00');
  });
  it('rounds down to cents on request', () => {
    expect(formatMicros('24940523', { cents: true })).toBe('$24.94');
    expect(formatMicros('-9999', { cents: true })).toBe('-$0.01');
    expect(formatMicros('-20000', { cents: true })).toBe('-$0.02');
    expect(formatMicros('1000000', { cents: true })).toBe('$1.00');
  });
});

describe('formatCents', () => {
  it('drops .00 for round amounts', () => {
    expect(formatCents(2_500)).toBe('$25');
    expect(formatCents(100_000)).toBe('$1,000');
    expect(formatCents(1_050)).toBe('$10.50');
    expect(formatCents(1_005)).toBe('$10.05');
  });
});

describe('parseDollarsToCents', () => {
  it('parses plain amounts', () => {
    expect(parseDollarsToCents('25')).toBe(2_500);
    expect(parseDollarsToCents(' $25.5 ')).toBe(2_550);
    expect(parseDollarsToCents('1,000.05')).toBe(100_005);
    expect(parseDollarsToCents('7.')).toBe(700);
  });
  it('rejects anything else', () => {
    for (const bad of ['', '-5', '1.234', 'abc', '1e3', '0x10', '12345678']) {
      expect(parseDollarsToCents(bad)).toBeNull();
    }
  });
});

describe('parseUsdToMicros', () => {
  it('parses prices exactly and rejects zero, negatives and extra decimals', () => {
    expect(parseUsdToMicros('0.25')).toBe(250_000n);
    expect(parseUsdToMicros('$1,234.567891')).toBe(1_234_567_891n);
    expect(parseUsdToMicros('3')).toBe(3_000_000n);
    for (const bad of ['0', '0.000000', '-1', '1e3', '0.0000001', '', 'abc']) {
      expect(parseUsdToMicros(bad)).toBeNull();
    }
  });
});

describe('microsToGrains', () => {
  it('rounds down like the API', () => {
    expect(microsToGrains(25_000_000n, 250_000n)).toBe(10_000_000_000n);
    expect(microsToGrains(25_000_000n, 300_000n)).toBe(8_333_333_333n);
  });
});
