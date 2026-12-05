/**
 * Money arrives from the API as strings of integer micro-dollars (CLAUDE.md rule 4).
 * Formatting stays in BigInt so no float ever touches an amount.
 */
const MICROS_PER_DOLLAR = 1_000_000n;

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const MICROS_PER_CENT = 10_000n;

function floorToCents(micros: bigint): bigint {
  const rem = micros % MICROS_PER_CENT; // same sign as micros in BigInt
  return rem < 0n ? micros - rem - MICROS_PER_CENT : micros - rem;
}

/**
 * Format micro-dollars as USD. Shows cents, plus extra digits (up to 6) only when the
 * amount has sub-cent precision, e.g. "$12.50", "-$0.000125". With `cents`, the amount is
 * rounded down to whole cents (floor), so a balance is never overstated, even when negative.
 */
export function formatMicros(
  micros: string | bigint,
  opts: { signed?: boolean; cents?: boolean } = {},
): string {
  const raw = typeof micros === 'bigint' ? micros : BigInt(micros);
  const value = opts.cents ? floorToCents(raw) : raw;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const dollars = abs / MICROS_PER_DOLLAR;
  const digits = (abs % MICROS_PER_DOLLAR).toString().padStart(6, '0');
  let fraction = digits.replace(/0+$/, '');
  if (fraction.length < 2) fraction = fraction.padEnd(2, '0');
  const sign = negative ? '-' : opts.signed && value > 0n ? '+' : '';
  return `${sign}$${groupThousands(dollars.toString())}.${fraction}`;
}

/** Format whole US cents, e.g. 2500 → "$25". Non-round amounts keep their cents. */
export function formatCents(cents: number): string {
  const dollars = Math.trunc(cents / 100);
  const rest = cents % 100;
  return `$${groupThousands(String(dollars))}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}

/**
 * Parse a dollar amount typed by a person ("25", "25.5", "1,000.00") into whole cents.
 * Returns null for anything that isn't a plain non-negative amount with at most 2 decimals.
 */
export function parseDollarsToCents(input: string): number | null {
  const s = input.trim().replace(/^\$/, '').replace(/,/g, '');
  const m = /^(\d{1,7})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/**
 * Parse a USD price typed by a person ("0.25", "$1,234.5") into integer micro-dollars, the
 * same way the API does (up to 6 decimals). Null for anything else, including 0.
 */
export function parseUsdToMicros(input: string): bigint | null {
  const s = input.trim().replace(/^\$/, '').replace(/,/g, '');
  const m = /^(\d{1,7})(?:\.(\d{0,6}))?$/.exec(s);
  if (!m) return null;
  const micros = BigInt(m[1] ?? '0') * MICROS_PER_DOLLAR + BigInt((m[2] ?? '').padEnd(6, '0'));
  return micros > 0n ? micros : null;
}

/** USD owed → PRL grains at a price per PRL, rounded down (same rule as the API). */
export function microsToGrains(micros: bigint, usdMicrosPerPrl: bigint): bigint {
  return (micros * 100_000_000n) / usdMicrosPerPrl;
}
