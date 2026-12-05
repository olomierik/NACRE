/**
 * PRL amounts (CLAUDE.md rule 4): integer grains as BigInt, 1 PRL = 10^8 grains
 * (`GrainPerPearl`, pearl-research-labs/pearl@88b0d21 node/btcutil/const.go).
 *
 * pearld writes amounts as exact decimal JSON numbers with 8 fraction digits
 * (node/rpc_amount.go). The RPC client keeps their source text (see `parseRpcJson`), so
 * they are converted here without ever passing through a float.
 */
export const GRAINS_PER_PRL = 100_000_000n;

const DECIMAL = /^(-)?(\d+)(?:\.(\d{1,8}))?$/;

/** "12.34500000" → 1234500000n. Throws on anything inexact (e.g. a 9th decimal). */
export function prlToGrains(value: string | number): bigint {
  if (typeof value === 'number') {
    // Only safe integers can arrive as numbers (see parseRpcJson).
    if (!Number.isSafeInteger(value)) throw new Error(`Inexact PRL amount: ${String(value)}`);
    return BigInt(value) * GRAINS_PER_PRL;
  }
  const m = DECIMAL.exec(value.trim());
  if (!m) throw new Error(`Invalid PRL amount: ${value}`);
  const grains = BigInt(m[2] ?? '0') * GRAINS_PER_PRL + BigInt((m[3] ?? '').padEnd(8, '0'));
  return m[1] ? -grains : grains;
}

/** 1234500000n → "12.345". Shortest exact decimal. */
export function grainsToPrl(grains: bigint): string {
  const neg = grains < 0n;
  const abs = neg ? -grains : grains;
  const frac = (abs % GRAINS_PER_PRL).toString().padStart(8, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${(abs / GRAINS_PER_PRL).toString()}${frac ? `.${frac}` : ''}`;
}

interface ReviverContext {
  source?: string;
}

/**
 * JSON.parse that keeps every number written with a fraction or exponent (or too large for
 * a double to hold exactly) as its exact source text, so decimal amounts never become
 * floats. Decided from the source text, not the parsed value: `20999999999.99999999` parses
 * to the float 21000000000, which *looks* like a safe integer. Needs JSON.parse source text
 * access (Node >= 22).
 */
export function parseRpcJson(text: string): unknown {
  return JSON.parse(text, function (
    this: unknown,
    _key: string,
    value: unknown,
    ctx?: ReviverContext,
  ) {
    if (typeof value !== 'number') return value;
    const source = ctx?.source;
    if (source === undefined) {
      throw new Error('JSON.parse source text access is required (Node >= 22)');
    }
    return /[.eE]/.test(source) || !Number.isSafeInteger(value) ? source : value;
  } as (key: string, value: unknown) => unknown);
}
