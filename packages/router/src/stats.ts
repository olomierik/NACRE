/**
 * Per-facilitator health: rolling success rate, EWMA latency and a circuit breaker.
 */

export type BreakerState = 'closed' | 'open' | 'half-open';

export interface BreakerOptions {
  /** Consecutive failures that open the circuit (default 3). */
  failureThreshold: number;
  /** First cool-down in ms; doubles on each failed trial, capped at `maxCooldownMs`. */
  cooldownMs: number;
  maxCooldownMs: number;
}

export const DEFAULT_BREAKER: BreakerOptions = {
  failureThreshold: 3,
  cooldownMs: 15_000,
  maxCooldownMs: 300_000,
};

const WINDOW = 50; // outcomes kept for the success rate
const LATENCY_ALPHA = 0.2;
// Prior: an unobserved facilitator is assumed 90% reliable, worth 2 observations.
const PRIOR_SUCCESS = 1.8;
const PRIOR_WEIGHT = 2;

export interface FacilitatorHealth {
  calls: number;
  successRate: number;
  latencyMs: number | undefined;
  state: BreakerState;
  consecutiveFailures: number;
  openUntil: number | undefined;
  lastError: string | undefined;
}

export class FacilitatorStats {
  private outcomes: boolean[] = [];
  private latency: number | undefined;
  private calls = 0;
  private consecutiveFailures = 0;
  private openUntil: number | undefined;
  private cooldown: number;
  private trialInFlight = false;
  private lastError: string | undefined;

  constructor(private readonly breaker: BreakerOptions = DEFAULT_BREAKER) {
    this.cooldown = breaker.cooldownMs;
  }

  record(ok: boolean, latencyMs: number, now: number, error?: string): void {
    this.calls += 1;
    this.outcomes.push(ok);
    if (this.outcomes.length > WINDOW) this.outcomes.shift();
    this.latency =
      this.latency === undefined
        ? latencyMs
        : this.latency * (1 - LATENCY_ALPHA) + latencyMs * LATENCY_ALPHA;
    this.trialInFlight = false;

    if (ok) {
      this.consecutiveFailures = 0;
      this.openUntil = undefined;
      this.cooldown = this.breaker.cooldownMs;
      return;
    }
    this.lastError = error;
    this.consecutiveFailures += 1;
    const wasTrial = this.openUntil !== undefined && now >= this.openUntil;
    if (wasTrial) {
      this.cooldown = Math.min(this.cooldown * 2, this.breaker.maxCooldownMs);
      this.openUntil = now + this.cooldown;
    } else if (this.consecutiveFailures >= this.breaker.failureThreshold) {
      this.openUntil = now + this.cooldown;
    }
  }

  state(now: number): BreakerState {
    if (this.openUntil === undefined) return 'closed';
    return now >= this.openUntil ? 'half-open' : 'open';
  }

  /** Whether a call may be sent now. Half-open lets exactly one trial through. */
  available(now: number): boolean {
    const s = this.state(now);
    if (s === 'closed') return true;
    if (s === 'half-open' && !this.trialInFlight) return true;
    return false;
  }

  /** Marks the half-open trial as taken so concurrent calls do not pile onto it. */
  beginCall(now: number): void {
    if (this.state(now) === 'half-open') this.trialInFlight = true;
  }

  successRate(): number {
    const s = this.outcomes.filter(Boolean).length;
    return (s + PRIOR_SUCCESS) / (this.outcomes.length + PRIOR_WEIGHT);
  }

  latencyMs(): number | undefined {
    return this.latency;
  }

  reopensAt(): number {
    return this.openUntil ?? 0;
  }

  /** Seeds stats from another source (e.g. network-wide stats from the AetherPay API). */
  seed(successRate: number, latencyMs: number, samples: number): void {
    const n = Math.max(0, Math.min(WINDOW, Math.round(samples)));
    const good = Math.round(Math.max(0, Math.min(1, successRate)) * n);
    this.outcomes = [...Array<boolean>(good).fill(true), ...Array<boolean>(n - good).fill(false)];
    this.latency = latencyMs;
  }

  health(now: number): FacilitatorHealth {
    return {
      calls: this.calls,
      successRate: this.successRate(),
      latencyMs: this.latency,
      state: this.state(now),
      consecutiveFailures: this.consecutiveFailures,
      openUntil: this.openUntil,
      lastError: this.lastError,
    };
  }
}
