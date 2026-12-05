import { describe, expect, it } from 'vitest';
import { INITIAL_TRUST, nextTrust, shouldSuspend } from './trust.js';
import { grade, SPOT_CHECK_SUITE } from './suite.js';

describe('trust score', () => {
  it('is slow to earn and quick to lose, within 0..1', () => {
    expect(nextTrust(INITIAL_TRUST, true)).toBe(0.22);
    expect(nextTrust(INITIAL_TRUST, false)).toBe(0);
    expect(nextTrust(0.99, true)).toBe(1);
    expect(nextTrust(0.1, false)).toBe(0);
    let t = INITIAL_TRUST;
    for (let i = 0; i < 40; i++) t = nextTrust(t, true);
    expect(t).toBe(1);
  });

  it('suspends after 3 failures among the last 10 spot checks', () => {
    expect(shouldSuspend([false, true, false, true, true])).toBe(false);
    expect(shouldSuspend([false, true, false, true, false])).toBe(true);
    // Old failures beyond the window don't count.
    expect(shouldSuspend([...Array<boolean>(10).fill(true), false, false, false])).toBe(false);
  });
});

describe('known-answer suite', () => {
  it('grades answers, tolerating whitespace and punctuation', () => {
    const [add, , , ok] = SPOT_CHECK_SUITE;
    if (!add || !ok) throw new Error('suite changed');
    expect(grade(add, ' 42\n')).toBe(true);
    expect(grade(add, '24')).toBe(false);
    expect(grade(ok, 'OK.')).toBe(true);
    expect(grade(ok, 'OK, here you go')).toBe(false);
    expect(grade(ok, null)).toBe(false);
  });
});
