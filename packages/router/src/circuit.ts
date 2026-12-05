import type { CircuitPhase, CircuitState } from './types.js';

/** ARCHITECTURE: 5 consecutive failures or > 20% failures in 2 min → open for 60s. */
export interface CircuitConfig {
  consecutiveFailures: number;
  windowMs: number;
  failureRate: number;
  /** Minimum requests in the window before the failure rate counts. */
  minRequests: number;
  openMs: number;
}

export const DEFAULT_CIRCUIT: CircuitConfig = {
  consecutiveFailures: 5,
  windowMs: 120_000,
  failureRate: 0.2,
  minRequests: 10,
  openMs: 60_000,
};

export function newCircuit(now: number): CircuitState {
  return {
    consecutiveFailures: 0,
    windowStart: now,
    windowTotal: 0,
    windowFailures: 0,
    openUntil: null,
  };
}

export function circuitPhase(state: CircuitState, now: number): CircuitPhase {
  if (state.openUntil === null) return 'closed';
  return now < state.openUntil ? 'open' : 'half_open';
}

/** Failure rate within the current window (0 if the window has expired or is empty). */
export function failureRate(
  state: CircuitState,
  now: number,
  cfg: CircuitConfig = DEFAULT_CIRCUIT,
): number {
  if (now - state.windowStart >= cfg.windowMs || state.windowTotal === 0) return 0;
  return state.windowFailures / state.windowTotal;
}

/** Fold one request outcome into the circuit state (pure). */
export function recordOutcome(
  state: CircuitState,
  success: boolean,
  now: number,
  cfg: CircuitConfig = DEFAULT_CIRCUIT,
): CircuitState {
  const phase = circuitPhase(state, now);
  const windowExpired = now - state.windowStart >= cfg.windowMs;
  const base = windowExpired ? { windowStart: now, windowTotal: 0, windowFailures: 0 } : state;

  if (success) {
    // A success while half-open (or closed) closes the circuit.
    return {
      consecutiveFailures: 0,
      windowStart: base.windowStart,
      windowTotal: base.windowTotal + 1,
      windowFailures: base.windowFailures,
      openUntil: null,
    };
  }

  const next: CircuitState = {
    consecutiveFailures: state.consecutiveFailures + 1,
    windowStart: base.windowStart,
    windowTotal: base.windowTotal + 1,
    windowFailures: base.windowFailures + 1,
    openUntil: state.openUntil,
  };
  const rateTripped =
    next.windowTotal >= cfg.minRequests && next.windowFailures / next.windowTotal > cfg.failureRate;
  if (phase === 'half_open' || next.consecutiveFailures >= cfg.consecutiveFailures || rateTripped) {
    next.openUntil = now + cfg.openMs;
  }
  return next;
}
