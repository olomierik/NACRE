/**
 * Exact conversion between US-dollar decimal strings and integer micro-dollars
 * (CLAUDE.md rule 4: no floats for money). Used for admin-entered prices.
 */
const USD = /^(\d{1,12})(?:\.(\d{1,6}))?$/;

/** "0.28" → 280000n, "12" → 12000000n. Null for anything else (negatives, >6 decimals). */
export function parseUsdToMicros(input: string): bigint | null {
  const m = USD.exec(input.trim());
  if (!m) return null;
  return BigInt(m[1] ?? '0') * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
}

/** 280000n → "0.28", 12000000n → "12", -1500n → "-0.0015". Shortest exact form. */
export function microsToUsd(micros: bigint): string {
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${(abs / 1_000_000n).toString()}${frac ? `.${frac}` : ''}`;
}
