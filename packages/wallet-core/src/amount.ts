import { WalletError } from './errors.js';

/** 1 PRL = 10^8 grains (`GrainPerPearl`, pearl@88b0d21 node/btcutil/const.go). */
export const GRAINS_PER_PRL = 100_000_000n;
/** `MaxGrain` = 21e9 PRL: the largest amount any output or transaction may carry. */
export const MAX_GRAINS = 21_000_000_000n * GRAINS_PER_PRL;

const PRL_PATTERN = /^(\d{1,11})(?:\.(\d{1,8}))?$/;

/**
 * Parses a user-typed PRL amount ("12", "0.5", "1.23456789") into integer grains.
 * Exact: no floats are involved. Rejects signs, exponents, separators, more than
 * 8 decimals and amounts above MAX_GRAINS.
 */
export function parsePrl(input: string): bigint {
  const m = PRL_PATTERN.exec(input.trim());
  if (!m) {
    throw new WalletError(
      'invalid_amount',
      'Enter an amount like 12 or 0.5, with at most 8 decimal places.',
    );
  }
  const whole = BigInt(m[1] as string); // group 1 is required by the pattern
  const frac = BigInt((m[2] ?? '').padEnd(8, '0'));
  const grains = whole * GRAINS_PER_PRL + frac;
  if (grains > MAX_GRAINS) {
    throw new WalletError('invalid_amount', 'Amount is larger than the maximum possible.');
  }
  return grains;
}

/** Formats grains as PRL with no trailing zeros: 150000000n → "1.5", 1n → "0.00000001". */
export function formatPrl(grains: bigint): string {
  const negative = grains < 0n;
  const abs = negative ? -grains : grains;
  const whole = abs / GRAINS_PER_PRL;
  const frac = (abs % GRAINS_PER_PRL).toString().padStart(8, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toString()}${frac ? `.${frac}` : ''}`;
}
