import { describe, expect, it } from 'vitest';
import {
  circuitPhase,
  DEFAULT_CIRCUIT,
  failureRate,
  newCircuit,
  recordOutcome,
} from './circuit.js';
import type { CircuitState } from './types.js';

const fail = (s: CircuitState, now: number) => recordOutcome(s, false, now);
const ok = (s: CircuitState, now: number) => recordOutcome(s, true, now);

describe('circuit breaker', () => {
  it('starts closed', () => {
    const s = newCircuit(0);
    expect(circuitPhase(s, 0)).toBe('closed');
    expect(failureRate(s, 0)).toBe(0);
  });

  it('opens after 5 consecutive failures, for 60s, then half-opens', () => {
    let s = newCircuit(0);
    for (let i = 0; i < 4; i++) s = fail(s, 1000 + i);
    expect(circuitPhase(s, 1004)).toBe('closed');
    s = fail(s, 1005);
    expect(circuitPhase(s, 1005)).toBe('open');
    expect(circuitPhase(s, 1005 + 59_999)).toBe('open');
    expect(circuitPhase(s, 1005 + 60_000)).toBe('half_open');
  });

  it('a success resets consecutive failures and closes a half-open circuit', () => {
    let s = newCircuit(0);
    for (let i = 0; i < 5; i++) s = fail(s, i);
    s = ok(s, 70_000);
    expect(circuitPhase(s, 70_000)).toBe('closed');
    expect(s.consecutiveFailures).toBe(0);
  });

  it('a failure while half-open re-opens immediately', () => {
    let s = newCircuit(0);
    for (let i = 0; i < 5; i++) s = fail(s, i);
    s = fail(s, 61_000);
    expect(circuitPhase(s, 61_000)).toBe('open');
    expect(s.openUntil).toBe(121_000);
  });

  it('opens when > 20% of at least 10 requests in 2 min fail', () => {
    let s = newCircuit(0);
    // 8 ok + 2 fail = 20% → not tripped (needs > 20%)
    for (let i = 0; i < 7; i++) s = ok(s, i);
    s = fail(s, 8);
    s = ok(s, 9);
    s = fail(s, 10);
    expect(s.windowTotal).toBe(10);
    expect(circuitPhase(s, 10)).toBe('closed');
    s = fail(s, 11); // 3/11 > 20%
    expect(circuitPhase(s, 11)).toBe('open');
    expect(failureRate(s, 11)).toBeCloseTo(3 / 11);
  });

  it('does not trip on rate below the minimum sample size', () => {
    let s = newCircuit(0);
    s = fail(s, 1);
    s = ok(s, 2);
    expect(circuitPhase(s, 2)).toBe('closed');
    expect(failureRate(s, 2)).toBe(0.5);
  });

  it('starts a fresh window after 2 minutes', () => {
    let s = newCircuit(0);
    s = fail(s, 1);
    expect(failureRate(s, DEFAULT_CIRCUIT.windowMs + 1)).toBe(0);
    s = ok(s, DEFAULT_CIRCUIT.windowMs + 1);
    expect(s).toMatchObject({
      windowStart: DEFAULT_CIRCUIT.windowMs + 1,
      windowTotal: 1,
      windowFailures: 0,
    });
    s = fail(s, 3 * DEFAULT_CIRCUIT.windowMs);
    expect(s).toMatchObject({
      windowStart: 3 * DEFAULT_CIRCUIT.windowMs,
      windowTotal: 1,
      windowFailures: 1,
    });
  });
});
