/**
 * Guarantee terms: the measurable promises a provider bonds (uptime, 95th-percentile
 * response time, error rate, valid response format) and what a broken promise pays.
 * The same terms are registered in GuaranteeRegistry on Base; changed terms apply from the
 * next epoch only, so a provider cannot weaken a promise during an outage.
 */
import { keccak256, stringToHex } from 'viem';
import { z } from 'zod';
import { parseUsd } from '../money.js';
import { usdAmountSchema } from '../policy/schema.js';

/** Version 1 settles hourly by default; a provider may choose up to daily. */
export const DEFAULT_EPOCH_SECONDS = 3_600;
export const MIN_EPOCH_SECONDS = 3_600;
export const MAX_EPOCH_SECONDS = 86_400;

/** "A month" for uptime and maintenance budgets: 30 days, the same on chain and off. */
export const MONTH_SECONDS = 30 * 86_400;
export const MONTH_MINUTES = MONTH_SECONDS / 60;

/** No buyer gets more than this share of an epoch's cap (version 1 anti-abuse rule). */
export const MAX_BUYER_SHARE_BPS = 2_000;

export const guaranteeTermsSchema = z
  .object({
    /** Promised uptime in basis points: 9990 = 99.9%. */
    uptimeTargetBps: z.number().int().min(9_000).max(9_999),
    /** Promised 95th-percentile response time per epoch. */
    p95LatencyMs: z.number().int().min(50).max(60_000),
    /** Largest share of calls that may fail (5xx or timeout), in bps: 100 = 1%. */
    maxErrorRateBps: z.number().int().min(0).max(5_000),
    /** Largest share of successful calls that may fail the declared format, in bps. */
    maxSchemaFailBps: z.number().int().min(0).max(5_000).default(100),
    /** k: a buyer receives k times what it spent in breached minutes. */
    payoutMultiple: z.number().int().min(1).max(100),
    /** Most an epoch can pay out in total. */
    epochCapUsd: usdAmountSchema,
    /** Below this bond the guarantee is marked under-bonded and loses its badge. */
    minBondUsd: usdAmountSchema,
    epochSeconds: z
      .number()
      .int()
      .min(MIN_EPOCH_SECONDS)
      .max(MAX_EPOCH_SECONDS)
      .refine(
        (s) => 86_400 % s === 0,
        'Epochs must divide a day evenly (1, 2, 3, 4, 6, 8, 12 or 24 hours)',
      )
      .default(DEFAULT_EPOCH_SECONDS),
  })
  .strict()
  .refine((t) => parseUsd(t.epochCapUsd) > 0n, {
    error: 'The epoch cap must be above zero',
    path: ['epochCapUsd'],
  })
  .refine((t) => parseUsd(t.minBondUsd) >= parseUsd(t.epochCapUsd), {
    error: 'The minimum bond must cover at least one epoch cap',
    path: ['minBondUsd'],
  });

export type GuaranteeTerms = z.output<typeof guaranteeTermsSchema>;
export type GuaranteeTermsInput = z.input<typeof guaranteeTermsSchema>;

export function parseGuaranteeTerms(input: unknown): GuaranteeTerms {
  return guaranteeTermsSchema.parse(input);
}

/** Minutes of downtime a month the uptime promise allows (99.9% allows 43). */
export function allowedDownMinutes(uptimeTargetBps: number): number {
  return Math.floor((MONTH_MINUTES * (10_000 - uptimeTargetBps)) / 10_000);
}

/** bps as a short percent string: 9990 -> "99.9", 100 -> "1". */
export function bpsToPct(bps: number): string {
  const s = (bps / 100).toFixed(2);
  return s.replace(/\.?0+$/, '');
}

/** The endpoint hash registered on chain: keccak256("GET https://api.example.com/v1/x"). */
export function endpointHash(method: string, url: string): `0x${string}` {
  return keccak256(stringToHex(`${method.toUpperCase()} ${url}`));
}

/** The `Terms` struct GuaranteeRegistry takes (USDC amounts in 6-decimal units). */
export interface OnchainTerms {
  endpointHash: `0x${string}`;
  uptimeTargetBps: number;
  p95LatencyMs: number;
  maxErrorRateBps: number;
  maxSchemaFailBps: number;
  payoutMultiple: number;
  epochLength: number;
  epochCap: bigint;
  minBond: bigint;
}

export function toOnchainTerms(t: GuaranteeTerms, method: string, url: string): OnchainTerms {
  return {
    endpointHash: endpointHash(method, url),
    uptimeTargetBps: t.uptimeTargetBps,
    p95LatencyMs: t.p95LatencyMs,
    maxErrorRateBps: t.maxErrorRateBps,
    maxSchemaFailBps: t.maxSchemaFailBps,
    payoutMultiple: t.payoutMultiple,
    epochLength: t.epochSeconds,
    epochCap: parseUsd(t.epochCapUsd),
    minBond: parseUsd(t.minBondUsd),
  };
}

/** Terms in force in `epoch`: pending terms take over from their epoch on. */
export function termsAt(
  g: { terms: unknown; pendingTerms: unknown; pendingFromEpoch: number | null },
  epoch: number,
): GuaranteeTerms {
  if (g.pendingTerms && g.pendingFromEpoch !== null && epoch >= g.pendingFromEpoch) {
    return parseGuaranteeTerms(g.pendingTerms);
  }
  return parseGuaranteeTerms(g.terms);
}

/**
 * A terms change, checked: the epoch length is fixed for the life of a guarantee (epoch
 * numbers would otherwise move), and the new terms apply from the epoch after `currentEpoch`.
 */
export function scheduleTermsChange(
  current: GuaranteeTerms,
  next: GuaranteeTerms,
  currentEpoch: number,
): { fromEpoch: number } | { error: string } {
  if (next.epochSeconds !== current.epochSeconds) {
    return { error: 'The epoch length cannot change; register a new guarantee instead' };
  }
  return { fromEpoch: currentEpoch + 1 };
}
