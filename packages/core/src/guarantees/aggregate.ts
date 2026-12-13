/**
 * Epoch aggregation: turns monitor probes and buyer receipts into an epoch result.
 *
 * - A minute is down when at least two thirds of the active regions saw a failure or timeout
 *   in it. Real-traffic receipts add weight (a minute where a monitor confirmed a problem and
 *   most paid calls failed is down too) but never mark a minute down on their own.
 * - Response time is the median across regions in each minute, then the 95th percentile of
 *   those minutes across the epoch.
 * - Error and format rates count paid monitor calls and countable receipts.
 * - Announced maintenance minutes count for nothing.
 * - A one-sided receipt (the provider did not sign) counts only if monitors confirmed a
 *   problem in the epoch, so withholding signatures does not dodge claims.
 */
import { epochMinutes, minuteOf } from './epochs.js';
import { isFailedCall } from './receipts.js';
import { allowedDownMinutes, type GuaranteeTerms } from './terms.js';

export interface ProbeSample {
  region: string;
  /** Unix ms. */
  at: number;
  kind: 'health' | 'paid';
  ok: boolean;
  status: number;
  latencyMs: number | null;
  schemaOk: boolean | null;
}

export interface ReceiptSample {
  buyer: string;
  /** tStart, Unix ms. */
  at: number;
  amountMicros: bigint;
  status: number;
  schemaOk: boolean;
  providerSigned: boolean;
}

export interface EpochInput {
  epoch: number;
  terms: GuaranteeTerms;
  /** Regions with at least one active monitor (the two-thirds rule counts against these). */
  activeRegions: number;
  probes: readonly ProbeSample[];
  receipts: readonly ReceiptSample[];
  /** Announced maintenance windows, Unix ms [start, end). */
  maintenance: readonly { start: number; end: number }[];
  /** Down minutes already counted in this 30-day month before this epoch. */
  priorMonthDownMinutes: number;
}

export type Breach = 'uptime' | 'latency' | 'errors' | 'format';

export interface EpochOutcome {
  minutesObserved: number;
  downMinutes: number;
  monthDownMinutes: number;
  p95LatencyMs: number | null;
  errorRateBps: number;
  schemaFailBps: number;
  /** Calls the error rate was measured on. */
  calls: number;
  breaches: Breach[];
  breached: boolean;
  /** Minute starts (ms) in which spend is paid back. */
  breachedMinutes: number[];
  /** Whether any monitor saw a failure this epoch (gates one-sided receipts). */
  monitorConfirmed: boolean;
  /** All receipts' value in the epoch (covered volume, for the protocol fee). */
  coveredMicros: bigint;
  /** Per buyer (lowercase address): spend in breached minutes, countable receipts only. */
  breachedSpend: Map<string, bigint>;
}

/** Rates on fewer calls than this are too noisy to break a promise. */
export const MIN_CALLS_FOR_RATE = 20;
/** Latency needs this many observed minutes in the epoch. */
export const MIN_MINUTES_FOR_LATENCY = 10;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] ?? 0) : Math.round(((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
}

/** Nearest-rank percentile. */
export function percentile(xs: readonly number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * s.length);
  return s[Math.min(s.length, Math.max(1, rank)) - 1] ?? null;
}

export function aggregateEpoch(input: EpochInput): EpochOutcome {
  const { terms } = input;
  const inMaintenance = (ms: number) => input.maintenance.some((w) => ms >= w.start && ms < w.end);
  const minutes = epochMinutes(input.epoch, terms.epochSeconds).filter((m) => !inMaintenance(m));
  const minuteSet = new Set(minutes);

  // Probes by minute, then by region.
  const byMinute = new Map<number, Map<string, ProbeSample[]>>();
  for (const p of input.probes) {
    const m = minuteOf(p.at);
    if (!minuteSet.has(m)) continue;
    let regions = byMinute.get(m);
    if (!regions) byMinute.set(m, (regions = new Map<string, ProbeSample[]>()));
    const list = regions.get(p.region);
    if (list) list.push(p);
    else regions.set(p.region, [p]);
  }

  let monitorConfirmed = false;
  for (const regions of byMinute.values()) {
    for (const list of regions.values()) if (list.some((p) => !p.ok)) monitorConfirmed = true;
  }
  const countable = input.receipts.filter(
    (r) => minuteSet.has(minuteOf(r.at)) && (r.providerSigned || monitorConfirmed),
  );
  const receiptsByMinute = new Map<number, ReceiptSample[]>();
  for (const r of countable) {
    const m = minuteOf(r.at);
    const list = receiptsByMinute.get(m);
    if (list) list.push(r);
    else receiptsByMinute.set(m, [r]);
  }

  const down: number[] = [];
  const minuteLatency: number[] = [];
  let observed = 0;
  for (const m of minutes) {
    const regions = byMinute.get(m);
    if (!regions || regions.size === 0) continue;
    observed += 1;
    let failing = 0;
    const lat: number[] = [];
    for (const list of regions.values()) {
      if (list.some((p) => !p.ok)) failing += 1;
      const ok = list.filter((p) => p.ok && p.latencyMs !== null).map((p) => p.latencyMs ?? 0);
      if (ok.length > 0) lat.push(median(ok));
    }
    if (lat.length > 0) minuteLatency.push(median(lat));
    const twoThirds = input.activeRegions > 0 && failing * 3 >= input.activeRegions * 2;
    const rs = receiptsByMinute.get(m) ?? [];
    const failedReceipts = rs.filter((r) => isFailedCall(r.status)).length;
    const confirmedByTraffic = failing >= 1 && rs.length > 0 && failedReceipts * 2 > rs.length;
    if (twoThirds || confirmedByTraffic) down.push(m);
  }

  // Error and format rates: paid monitor calls plus countable receipts.
  const calls = [
    ...input.probes
      .filter((p) => p.kind === 'paid' && minuteSet.has(minuteOf(p.at)))
      .map((p) => ({ status: p.status, schemaOk: p.schemaOk ?? true })),
    ...countable.map((r) => ({ status: r.status, schemaOk: r.schemaOk })),
  ];
  const failed = calls.filter((c) => isFailedCall(c.status)).length;
  const okCalls = calls.filter((c) => c.status >= 200 && c.status < 300);
  const badFormat = okCalls.filter((c) => !c.schemaOk).length;
  const errorRateBps = calls.length > 0 ? Math.floor((failed * 10_000) / calls.length) : 0;
  const schemaFailBps = okCalls.length > 0 ? Math.floor((badFormat * 10_000) / okCalls.length) : 0;
  const p95 = percentile(minuteLatency, 95);

  const breaches: Breach[] = [];
  let breachedMinutes: number[] = [];
  const allowed = allowedDownMinutes(terms.uptimeTargetBps);
  const monthDown = input.priorMonthDownMinutes + down.length;
  // Breached only by downtime in this epoch that goes past the month's allowance: an epoch
  // with no downtime is not a breach just because earlier epochs used the allowance up.
  if (down.length > 0 && monthDown > allowed) {
    breaches.push('uptime');
    const left = Math.max(0, allowed - input.priorMonthDownMinutes);
    breachedMinutes = down.slice(left);
  }
  const wholeEpoch: Breach[] = [];
  if (p95 !== null && minuteLatency.length >= MIN_MINUTES_FOR_LATENCY && p95 > terms.p95LatencyMs)
    wholeEpoch.push('latency');
  if (calls.length >= MIN_CALLS_FOR_RATE && errorRateBps > terms.maxErrorRateBps)
    wholeEpoch.push('errors');
  if (okCalls.length >= MIN_CALLS_FOR_RATE && schemaFailBps > terms.maxSchemaFailBps)
    wholeEpoch.push('format');
  if (wholeEpoch.length > 0) {
    breaches.push(...wholeEpoch);
    breachedMinutes = minutes;
  }

  const breachedSet = new Set(breachedMinutes);
  const breachedSpend = new Map<string, bigint>();
  for (const r of countable) {
    if (!breachedSet.has(minuteOf(r.at))) continue;
    const b = r.buyer.toLowerCase();
    breachedSpend.set(b, (breachedSpend.get(b) ?? 0n) + r.amountMicros);
  }
  const coveredMicros = input.receipts
    .filter((r) => minuteSet.has(minuteOf(r.at)))
    .reduce((n, r) => n + r.amountMicros, 0n);

  return {
    minutesObserved: observed,
    downMinutes: down.length,
    monthDownMinutes: monthDown,
    p95LatencyMs: p95,
    errorRateBps,
    schemaFailBps,
    calls: calls.length,
    breaches,
    breached: breaches.length > 0,
    breachedMinutes,
    monitorConfirmed,
    coveredMicros,
    breachedSpend,
  };
}
