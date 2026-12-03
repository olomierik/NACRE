/**
 * Trust score (0..1) for miner endpoints; the router weights it (packages/router) and
 * M11 uses it for traffic share caps. Deliberately simple and asymmetric: trust is slow
 * to earn and quick to lose.
 */
export const INITIAL_TRUST = 0.2;
export const TRUST_PASS_STEP = 0.02;
export const TRUST_FAIL_STEP = 0.2;
/** Suspend after this many failed spot checks among the last SPOT_WINDOW. */
export const SPOT_FAILS_TO_SUSPEND = 3;
export const SPOT_WINDOW = 10;
/** Pause routing after this many consecutive failed health checks. */
export const HEALTH_FAILS_TO_PAUSE = 3;

export function nextTrust(current: number, passed: boolean): number {
  const next = passed ? current + TRUST_PASS_STEP : current - TRUST_FAIL_STEP;
  return Math.round(Math.min(1, Math.max(0, next)) * 10_000) / 10_000;
}

/** `recent` is newest first. */
export function shouldSuspend(recent: readonly boolean[]): boolean {
  return recent.slice(0, SPOT_WINDOW).filter((passed) => !passed).length >= SPOT_FAILS_TO_SUSPEND;
}
