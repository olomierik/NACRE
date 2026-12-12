import { describe, expect, it } from 'vitest';
import { activePlan, limitsFor, PRO_MONTHLY_MICROS, proExtension } from '../src/index.js';

const now = new Date('2026-12-12T00:00:00Z');

describe('plans', () => {
  it('is PRO only while a payment covers now', () => {
    expect(activePlan({ plan: 'PRO', planUntil: new Date('2027-01-01T00:00:00Z') }, now)).toBe(
      'PRO',
    );
    expect(activePlan({ plan: 'PRO', planUntil: new Date('2026-12-01T00:00:00Z') }, now)).toBe(
      'FREE',
    );
    expect(activePlan({ plan: 'PRO', planUntil: null }, now)).toBe('FREE');
    expect(limitsFor({ plan: 'FREE', planUntil: null }, now).liveBudgetMicros).toBe(500_000_000n);
  });

  it('buys whole months and stacks renewals', () => {
    expect(proExtension(PRO_MONTHLY_MICROS - 1n, null, now)).toBeNull();
    const one = proExtension(PRO_MONTHLY_MICROS, null, now);
    expect(one).toEqual({ months: 1, paidUntil: new Date('2027-01-12T00:00:00Z') });
    const renew = proExtension(PRO_MONTHLY_MICROS * 3n, one?.paidUntil ?? null, now);
    expect(renew?.paidUntil.toISOString()).toBe('2027-04-12T00:00:00.000Z');
    // An expired plan restarts from now.
    const late = proExtension(PRO_MONTHLY_MICROS, new Date('2026-01-01T00:00:00Z'), now);
    expect(late?.paidUntil.toISOString()).toBe('2027-01-12T00:00:00.000Z');
    expect(proExtension(PRO_MONTHLY_MICROS * 100n, null, now)?.months).toBe(24);
  });
});
