/**
 * SmartFacilitatorRouter: one x402 `FacilitatorClient` in front of many facilitators.
 *
 * Plug it in anywhere the x402 SDK takes a facilitator client:
 *   new x402ResourceServer(router)
 *
 * Selection per payment: candidates are facilitators that advertise the payment's
 * (x402Version, scheme, network) in `/supported`; open circuits are skipped; the rest are
 * scored by fee (for this payment's amount), success rate and latency.
 *
 * Safety rules:
 * - verify is side-effect free, so it fails over to the next candidate on transport errors.
 *   A `VerifyError` is the facilitator's verdict on the payment and is returned as-is.
 * - settle sticks to the facilitator that verified the payment, and never fails over after
 *   a request may have reached a facilitator (a timeout is indeterminate: the payment may
 *   have settled). It only moves on when the connection was refused before sending.
 */
import { createHash } from 'node:crypto';
import {
  matchNetwork,
  noopLogger,
  parseUsd,
  requirementToMicros,
  type FacilitatorObservation,
  type Logger,
} from '@aetherpay/core';
import { HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/server';
import {
  SettleError,
  VerifyError,
  type PaymentPayload,
  type PaymentRequirements,
  type SettleResponse,
  type SupportedKind,
  type SupportedResponse,
  type VerifyResponse,
} from '@x402/core/types';
import {
  DEFAULT_BREAKER,
  FacilitatorStats,
  type BreakerOptions,
  type FacilitatorHealth,
} from './stats.js';

export interface FacilitatorFee {
  /** Flat fee per settled payment, USD decimal string (e.g. "0.001"). */
  flatUsd?: string;
  /** Percentage fee in basis points of the payment amount. */
  bps?: number;
}

export interface FacilitatorEndpoint {
  /** Stable id used in stats, logs and the dashboard (e.g. "x402-org", "cdp"). */
  id: string;
  name?: string;
  /** Base URL of an HTTP facilitator (exposes /verify, /settle, /supported). */
  url?: string;
  /** Or any custom x402 FacilitatorClient (e.g. one from a facilitator's own SDK). */
  client?: FacilitatorClient;
  /** Flat auth headers sent on every request (e.g. `{ Authorization: 'Bearer ...' }`). */
  headers?: Record<string, string> | (() => Promise<Record<string, string>>);
  timeoutMs?: number;
  /** Advertised fee. Facilitators do not report fees in the protocol, so this is configured. */
  fee?: FacilitatorFee;
  /** Restrict this facilitator to some networks (CAIP-2 ids or `eip155:*`). */
  networks?: string[];
  /** Lower runs first under the `priority` strategy; also breaks score ties. */
  priority?: number;
}

export type RoutingStrategy = 'balanced' | 'cheapest' | 'fastest' | 'reliable' | 'priority';

export interface RoutingWeights {
  fee: number;
  latency: number;
  reliability: number;
}

export const STRATEGY_WEIGHTS: Record<Exclude<RoutingStrategy, 'priority'>, RoutingWeights> = {
  balanced: { fee: 0.3, latency: 0.3, reliability: 0.4 },
  cheapest: { fee: 0.7, latency: 0.1, reliability: 0.2 },
  fastest: { fee: 0.1, latency: 0.7, reliability: 0.2 },
  reliable: { fee: 0.1, latency: 0.2, reliability: 0.7 },
};

export interface SmartRouterOptions {
  facilitators: FacilitatorEndpoint[];
  strategy?: RoutingStrategy | RoutingWeights;
  /** How long a facilitator's /supported answer is cached (default 5 min). */
  supportedTtlMs?: number;
  breaker?: Partial<BreakerOptions>;
  /** How long verify→settle stickiness is remembered (default 15 min). */
  stickyTtlMs?: number;
  /** Max facilitators tried for one verify (default 3). */
  maxVerifyAttempts?: number;
  /** Called after every facilitator call; use it to ship stats to the AetherPay API. */
  onObservation?: (obs: FacilitatorObservation) => void;
  logger?: Logger;
  /** Injected clock, for tests. */
  now?: () => number;
}

export interface RouteDecision {
  facilitatorId: string;
  score: number;
  feeMicros: bigint;
}

interface Entry {
  endpoint: FacilitatorEndpoint;
  client: FacilitatorClient;
  stats: FacilitatorStats;
  supported?: { value: SupportedResponse; expires: number };
  supportedError?: string | undefined;
}

// Errors raised before any byte reaches the server. ECONNRESET is deliberately excluded (ambiguous).
const CONNECTION_REFUSED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
const DEFAULT_LATENCY_MS = 1_000;

export class NoFacilitatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoFacilitatorError';
  }
}

export class SmartFacilitatorRouter implements FacilitatorClient {
  private readonly entries: Entry[];
  private readonly weights: RoutingWeights | 'priority';
  private readonly supportedTtlMs: number;
  private readonly stickyTtlMs: number;
  private readonly maxVerifyAttempts: number;
  private readonly sticky = new Map<string, { id: string; expires: number }>();
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly onObservation: ((obs: FacilitatorObservation) => void) | undefined;

  constructor(opts: SmartRouterOptions) {
    if (opts.facilitators.length === 0) throw new Error('At least one facilitator is required');
    const ids = new Set<string>();
    const breaker = { ...DEFAULT_BREAKER, ...opts.breaker };
    this.entries = opts.facilitators.map((endpoint) => {
      if (ids.has(endpoint.id)) throw new Error(`Duplicate facilitator id: ${endpoint.id}`);
      ids.add(endpoint.id);
      return { endpoint, client: buildClient(endpoint), stats: new FacilitatorStats(breaker) };
    });
    const strategy = opts.strategy ?? 'balanced';
    this.weights =
      typeof strategy === 'string'
        ? strategy === 'priority'
          ? 'priority'
          : STRATEGY_WEIGHTS[strategy]
        : strategy;
    this.supportedTtlMs = opts.supportedTtlMs ?? 300_000;
    this.stickyTtlMs = opts.stickyTtlMs ?? 900_000;
    this.maxVerifyAttempts = opts.maxVerifyAttempts ?? 3;
    this.log = opts.logger ?? noopLogger;
    this.now = opts.now ?? Date.now;
    this.onObservation = opts.onObservation;
  }

  // ---------------------------------------------------------------- FacilitatorClient

  async getSupported(): Promise<SupportedResponse> {
    const results = await Promise.all(this.entries.map((e) => this.supportedOf(e)));
    const kinds = new Map<string, SupportedKind>();
    const extensions = new Set<string>();
    const signers: Record<string, string[]> = {};
    for (const r of results) {
      if (!r) continue;
      for (const k of r.kinds) kinds.set(kindKey(k.x402Version, k.scheme, k.network), k);
      for (const x of r.extensions) extensions.add(x);
      for (const [family, list] of Object.entries(r.signers)) {
        signers[family] = [...new Set([...(signers[family] ?? []), ...list])];
      }
    }
    if (kinds.size === 0) {
      throw new NoFacilitatorError(
        `No facilitator answered /supported: ${this.entries.map((e) => `${e.endpoint.id}: ${e.supportedError ?? 'no kinds'}`).join('; ')}`,
      );
    }
    return { kinds: [...kinds.values()], extensions: [...extensions], signers };
  }

  async verify(
    payload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<VerifyResponse> {
    const ranked = await this.rank(payload.x402Version, requirements);
    let lastError: unknown;
    let attempts = 0;
    for (const { entry } of ranked) {
      if (attempts >= this.maxVerifyAttempts) break;
      attempts += 1;
      const started = this.now();
      entry.stats.beginCall(started);
      try {
        const res = await entry.client.verify(payload, requirements);
        this.observe(entry, 'verify', requirements.network, true, started);
        this.remember(payload, entry.endpoint.id);
        return res;
      } catch (err) {
        if (err instanceof VerifyError) {
          // The facilitator answered: the payment itself is invalid. Healthy facilitator.
          this.observe(entry, 'verify', requirements.network, true, started);
          this.remember(payload, entry.endpoint.id);
          throw err;
        }
        this.observe(entry, 'verify', requirements.network, false, started, err);
        this.log.warn('facilitator verify failed, trying next', {
          facilitator: entry.endpoint.id,
          error: errorMessage(err),
        });
        lastError = err;
      }
    }
    throw lastError !== undefined
      ? toError(lastError)
      : new NoFacilitatorError(
          `No facilitator supports ${requirements.scheme} on ${requirements.network}`,
        );
  }

  async settle(
    payload: PaymentPayload,
    requirements: PaymentRequirements,
  ): Promise<SettleResponse> {
    const ranked = await this.rank(payload.x402Version, requirements);
    const stickyId = this.stickyFor(payload);
    if (stickyId) {
      const idx = ranked.findIndex((r) => r.entry.endpoint.id === stickyId);
      if (idx > 0) ranked.unshift(...ranked.splice(idx, 1));
    }
    let lastError: unknown;
    for (const { entry } of ranked) {
      const started = this.now();
      entry.stats.beginCall(started);
      try {
        const res = await entry.client.settle(payload, requirements);
        this.observe(entry, 'settle', requirements.network, res.success, started, res.errorReason);
        this.remember(payload, entry.endpoint.id);
        return res;
      } catch (err) {
        this.observe(entry, 'settle', requirements.network, false, started, err);
        this.remember(payload, entry.endpoint.id);
        if (err instanceof SettleError || !isRefusedBeforeSend(err)) {
          // The facilitator may have broadcast the transfer. Never try another one.
          throw err;
        }
        this.log.warn('facilitator unreachable for settle, trying next', {
          facilitator: entry.endpoint.id,
          error: errorMessage(err),
        });
        lastError = err;
      }
    }
    throw lastError !== undefined
      ? toError(lastError)
      : new NoFacilitatorError(
          `No facilitator supports ${requirements.scheme} on ${requirements.network}`,
        );
  }

  // ---------------------------------------------------------------- introspection

  /** The facilitator that handled (or is handling) this payment, if known. */
  facilitatorFor(payload: PaymentPayload): string | undefined {
    return this.stickyFor(payload);
  }

  /** Which facilitator would be picked now for these requirements, with its score. */
  async preview(x402Version: number, requirements: PaymentRequirements): Promise<RouteDecision[]> {
    const ranked = await this.rank(x402Version, requirements);
    return ranked.map((r) => ({
      facilitatorId: r.entry.endpoint.id,
      score: r.score,
      feeMicros: r.feeMicros,
    }));
  }

  /** Health snapshot for dashboards. */
  health(): Array<
    { id: string; name: string; fee: FacilitatorFee | undefined } & FacilitatorHealth
  > {
    const now = this.now();
    return this.entries.map((e) => ({
      id: e.endpoint.id,
      name: e.endpoint.name ?? e.endpoint.id,
      fee: e.endpoint.fee,
      ...e.stats.health(now),
    }));
  }

  /** Warm-starts a facilitator's stats (e.g. from network-wide numbers). */
  seedStats(id: string, s: { successRate: number; latencyMs: number; samples: number }): void {
    this.entries
      .find((e) => e.endpoint.id === id)
      ?.stats.seed(s.successRate, s.latencyMs, s.samples);
  }

  // ---------------------------------------------------------------- internals

  private async supportedOf(entry: Entry): Promise<SupportedResponse | undefined> {
    const now = this.now();
    if (entry.supported && entry.supported.expires > now) return entry.supported.value;
    const started = now;
    try {
      const value = await entry.client.getSupported();
      entry.supported = { value, expires: this.now() + this.supportedTtlMs };
      entry.supportedError = undefined;
      this.observe(entry, 'supported', undefined, true, started);
      return value;
    } catch (err) {
      entry.supportedError = errorMessage(err);
      this.observe(entry, 'supported', undefined, false, started, err);
      // Keep serving a stale answer rather than dropping a facilitator on one blip.
      return entry.supported?.value;
    }
  }

  private async rank(
    x402Version: number,
    req: PaymentRequirements,
  ): Promise<Array<{ entry: Entry; score: number; feeMicros: bigint }>> {
    const now = this.now();
    const supports = await Promise.all(this.entries.map((e) => this.supportedOf(e)));
    const candidates = this.entries.filter((e, i) => {
      if (e.endpoint.networks && !e.endpoint.networks.some((p) => matchNetwork(p, req.network)))
        return false;
      const sup = supports[i];
      return !!sup?.kinds.some(
        (k) =>
          k.x402Version === x402Version &&
          k.scheme === req.scheme &&
          matchNetwork(k.network, req.network),
      );
    });
    if (candidates.length === 0) {
      throw new NoFacilitatorError(
        `No configured facilitator supports x402 v${x402Version} ${req.scheme} on ${req.network}`,
      );
    }

    const amount = requirementToMicros(req) ?? 0n;
    const fees = candidates.map((e) => feeFor(e.endpoint.fee, amount));
    const latencies = candidates.map((e) => e.stats.latencyMs());
    const known = latencies.filter((l): l is number => l !== undefined);
    const fallbackLatency = known.length ? median(known) : DEFAULT_LATENCY_MS;
    const lat = latencies.map((l) => l ?? fallbackLatency);
    const maxFee = fees.reduce((a, b) => (b > a ? b : a), 0n);
    const maxLat = Math.max(...lat, 1);

    const scored = candidates.map((entry, i) => {
      const feeMicros = fees[i] ?? 0n;
      let score: number;
      if (this.weights === 'priority') {
        score = entry.endpoint.priority ?? this.entries.indexOf(entry);
      } else {
        const nf = maxFee > 0n ? Number((feeMicros * 10_000n) / maxFee) / 10_000 : 0;
        const nl = (lat[i] ?? fallbackLatency) / maxLat;
        const nr = 1 - entry.stats.successRate();
        score = this.weights.fee * nf + this.weights.latency * nl + this.weights.reliability * nr;
      }
      return { entry, score, feeMicros, available: entry.stats.available(now) };
    });

    const tieBreak = (a: (typeof scored)[number], b: (typeof scored)[number]) =>
      a.score - b.score ||
      (a.entry.endpoint.priority ?? 0) - (b.entry.endpoint.priority ?? 0) ||
      this.entries.indexOf(a.entry) - this.entries.indexOf(b.entry);
    const open = scored.filter((s) => s.available).sort(tieBreak);
    if (open.length > 0) return open;
    // Every circuit is open: try the one that reopens soonest rather than failing outright.
    return scored.sort((a, b) => a.entry.stats.reopensAt() - b.entry.stats.reopensAt()).slice(0, 1);
  }

  private observe(
    entry: Entry,
    operation: FacilitatorObservation['operation'],
    network: string | undefined,
    ok: boolean,
    started: number,
    err?: unknown,
  ): void {
    const end = this.now();
    const latencyMs = Math.max(0, end - started);
    if (operation !== 'supported')
      entry.stats.record(ok, latencyMs, end, err === undefined ? undefined : errorMessage(err));
    try {
      this.onObservation?.({
        facilitatorId: entry.endpoint.id,
        operation,
        ...(network ? { network } : {}),
        ok,
        latencyMs: Math.round(latencyMs),
        occurredAt: new Date(end).toISOString(),
      });
    } catch (hookErr) {
      this.log.error('onObservation hook threw', { error: errorMessage(hookErr) });
    }
  }

  private remember(payload: PaymentPayload, id: string): void {
    const now = this.now();
    if (this.sticky.size > 10_000) {
      for (const [k, v] of this.sticky) if (v.expires <= now) this.sticky.delete(k);
    }
    this.sticky.set(paymentKey(payload), { id, expires: now + this.stickyTtlMs });
  }

  private stickyFor(payload: PaymentPayload): string | undefined {
    const hit = this.sticky.get(paymentKey(payload));
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.sticky.delete(paymentKey(payload));
      return undefined;
    }
    return hit.id;
  }
}

function buildClient(endpoint: FacilitatorEndpoint): FacilitatorClient {
  if (endpoint.client) return endpoint.client;
  if (!endpoint.url) throw new Error(`Facilitator ${endpoint.id} needs a url or a client`);
  const headers = endpoint.headers;
  return new HTTPFacilitatorClient({
    url: endpoint.url,
    ...(endpoint.timeoutMs ? { timeoutMs: endpoint.timeoutMs } : {}),
    ...(headers
      ? {
          createAuthHeaders: async () => {
            const h = typeof headers === 'function' ? await headers() : headers;
            return { verify: h, settle: h, supported: h };
          },
        }
      : {}),
  });
}

/** Stable id for a payment: hash of its network, scheme and signed payload. */
export function paymentKey(payload: PaymentPayload): string {
  return createHash('sha256')
    .update(JSON.stringify([payload.accepted.network, payload.accepted.scheme, payload.payload]))
    .digest('hex');
}

export function feeFor(fee: FacilitatorFee | undefined, amountMicros: bigint): bigint {
  if (!fee) return 0n;
  const flat = fee.flatUsd ? parseUsd(fee.flatUsd) : 0n;
  const pct = fee.bps ? (amountMicros * BigInt(Math.round(fee.bps))) / 10_000n : 0n;
  return flat + pct;
}

function kindKey(v: number, scheme: string, network: string): string {
  return `${v}|${scheme}|${network}`;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(errorMessage(err));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : 'unknown error';
}

/** True only when the error proves the request never reached the facilitator. */
export function isRefusedBeforeSend(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string' && CONNECTION_REFUSED.has(code)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}
