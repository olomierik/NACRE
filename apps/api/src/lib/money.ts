/**
 * Money helpers. Amounts are integers (CLAUDE.md rule 4): USD in micro-dollars as BigInt.
 * Decimal strings are parsed exactly — never through floating point.
 */
const USD_RE = /^(\d+)(?:\.(\d{1,6}))?$/;

/** "0.32" → 320000n. Rejects negatives, exponents and more than 6 decimal places. */
export function usdToMicros(usd: string): bigint {
  const m = USD_RE.exec(usd.trim());
  if (!m) throw new Error(`Invalid USD amount: ${JSON.stringify(usd)}`);
  const whole = m[1] ?? '0';
  const frac = (m[2] ?? '').padEnd(6, '0');
  return BigInt(whole) * 1_000_000n + BigInt(frac);
}

/** 320000n → "0.32" */
export function microsToUsd(micros: bigint): string {
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toString()}${frac ? `.${frac}` : ''}`;
}

/** Add a percentage markup, rounding up to the next micro-dollar. */
export function withMarkupCeil(micros: bigint, percent: number): bigint {
  if (!Number.isInteger(percent) || percent < 0)
    throw new Error('markup percent must be a non-negative integer');
  const num = micros * BigInt(100 + percent);
  return (num + 99n) / 100n;
}

/**
 * Cost of a request in micro-dollars, rounded up: tokens × price-per-1M / 1M.
 * Rounding up per request means we never undercharge by a fraction of a micro-dollar.
 */
export function tokenCostMicros(tokens: number, microsPer1M: bigint): bigint {
  if (!Number.isSafeInteger(tokens) || tokens < 0)
    throw new Error('tokens must be a non-negative integer');
  const num = BigInt(tokens) * microsPer1M;
  return (num + 999_999n) / 1_000_000n;
}
