/**
 * USD amounts are carried as integer micro-dollars (1 USD = 1_000_000 micros), the same
 * precision as USDC's 6 decimals. Never use floating point for money.
 */
import { findStablecoin } from './chains.js';

export const MICROS_PER_USD = 1_000_000n;

const USD_RE = /^\$?\s*(\d+)(?:\.(\d{1,6}))?$/;

/**
 * Parses a USD amount: `"$0.01"`, `"0.01"`, `"12"`, or a number with at most 6 decimals.
 * Throws on negative, malformed or over-precise input.
 */
export function parseUsd(value: string | number): bigint {
  const text = typeof value === 'number' ? numberToPlain(value) : value.trim();
  const m = USD_RE.exec(text);
  if (!m) throw new Error(`Invalid USD amount: ${String(value)}`);
  const whole = BigInt(m[1] ?? '0');
  const frac = BigInt((m[2] ?? '').padEnd(6, '0'));
  return whole * MICROS_PER_USD + frac;
}

function numberToPlain(n: number): string {
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid USD amount: ${String(n)}`);
  // toFixed(7) then trim guards against binary noise without hiding >6dp inputs.
  const fixed = n.toFixed(7).replace(/0+$/, '').replace(/\.$/, '');
  return fixed;
}

/** Formats micros as a USD string with 2 to 6 decimals, e.g. `$0.01`, `$0.000123`. */
export function formatUsd(micros: bigint, opts: { symbol?: boolean } = {}): string {
  const negative = micros < 0n;
  const abs = negative ? -micros : micros;
  const whole = abs / MICROS_PER_USD;
  let frac = (abs % MICROS_PER_USD).toString().padStart(6, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  const body = `${whole.toLocaleString('en-US')}.${frac}`;
  return `${negative ? '-' : ''}${opts.symbol === false ? '' : '$'}${body}`;
}

/** Plain decimal string (no symbol, no grouping), e.g. `0.01`. Used in policies and APIs. */
export function microsToDecimal(micros: bigint): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / MICROS_PER_USD;
  const frac = (abs % MICROS_PER_USD).toString().padStart(6, '0').replace(/0+$/, '');
  return `${sign}${frac ? `${whole}.${frac}` : whole.toString()}`;
}

/** Converts an atomic token amount with `decimals` to micros, rounding up (conservative). */
export function atomicToMicros(amount: bigint, decimals: number): bigint {
  if (decimals === 6) return amount;
  if (decimals < 6) return amount * 10n ** BigInt(6 - decimals);
  const div = 10n ** BigInt(decimals - 6);
  return (amount + div - 1n) / div;
}

/**
 * Values an x402 payment requirement in USD micros. Returns `undefined` when the asset is
 * not a known USD stablecoin on that network: callers must treat that as "cannot be
 * valued" and refuse to apply USD limits optimistically.
 */
export function requirementToMicros(req: {
  network: string;
  asset: string;
  amount: string;
}): bigint | undefined {
  const coin = findStablecoin(req.network, req.asset);
  if (!coin) return undefined;
  if (!/^\d+$/.test(req.amount)) return undefined;
  return atomicToMicros(BigInt(req.amount), coin.decimals);
}

/** Converts USD micros to atomic USDC units on `network` (all registry USDCs use 6 dp). */
export function microsToAtomic(micros: bigint, decimals: number): bigint {
  if (decimals === 6) return micros;
  if (decimals > 6) return micros * 10n ** BigInt(decimals - 6);
  const div = 10n ** BigInt(6 - decimals);
  return (micros + div - 1n) / div;
}
