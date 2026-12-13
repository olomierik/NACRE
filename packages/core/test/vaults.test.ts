import { describe, expect, it } from 'vitest';
import {
  microsToDecimal,
  needsApproval,
  parseSpendVaultRules,
  replaySpend,
  spendLoosenings,
  validateSealSeconds,
  vaultPhase,
} from '../src/index.js';

const USD = 1_000_000n;
const now = new Date('2026-12-11T15:00:00Z');

describe('seal', () => {
  it('bounds the seal length', () => {
    expect(validateSealSeconds(3_599)).toMatch(/at least/);
    expect(validateSealSeconds(3_600)).toBeUndefined();
    expect(validateSealSeconds(31 * 86_400)).toMatch(/at most/);
  });

  it('derives the phase', () => {
    expect(vaultPhase({ sealedAt: null, sealedUntil: null }, now)).toBe('draft');
    expect(vaultPhase({ sealedAt: now, sealedUntil: new Date(now.getTime() + 1) }, now)).toBe(
      'sealed',
    );
    expect(vaultPhase({ sealedAt: now, sealedUntil: now }, now)).toBe('ended');
  });
});

describe('spend vault loosening', () => {
  const base = parseSpendVaultRules({
    policy: {
      limits: { daily: '20', perRequest: '0.05' },
      allow: { domains: ['*.example.com', 'data.io'] },
      deny: { payTo: ['0x000000000000000000000000000000000000dEaD'] },
      schedule: { timezone: 'UTC', days: [1, 2, 3, 4, 5], hours: { start: 8, end: 18 } },
    },
    approvalAbove: '1',
  });

  it('accepts tightening', () => {
    const tighter = parseSpendVaultRules({
      policy: {
        limits: { daily: '10', perRequest: '0.05', monthly: '100' },
        allow: { domains: ['api.example.com'] },
        deny: {
          payTo: [
            '0x000000000000000000000000000000000000dead',
            '0x1111111111111111111111111111111111111111',
          ],
        },
        schedule: { timezone: 'UTC', days: [1, 2], hours: { start: 9, end: 17 } },
      },
      approvalAbove: '0.5',
    });
    expect(spendLoosenings(base, tighter)).toEqual([]);
  });

  it('treats dropping or weakening "bonded APIs only" as loosening', () => {
    const bonded = parseSpendVaultRules({
      policy: { requireBond: { minBondUsd: '5000', minUptimePct: 99.5 } },
    });
    const fields = (rules: object) =>
      spendLoosenings(bonded, parseSpendVaultRules({ policy: rules })).map((l) => l.field);
    expect(fields({})).toEqual(['requireBond']);
    expect(fields({ requireBond: {} })).toEqual([
      'requireBond.minBondUsd',
      'requireBond.minUptimePct',
    ]);
    expect(fields({ requireBond: { minBondUsd: '1000', minUptimePct: 99.9 } })).toEqual([
      'requireBond.minBondUsd',
    ]);
    expect(fields({ requireBond: { minBondUsd: '10000', minUptimePct: 99.9 } })).toEqual([]);
    // Adding the rule is a tightening.
    expect(
      spendLoosenings(parseSpendVaultRules({ policy: {} }), bonded).map((l) => l.field),
    ).toEqual([]);
  });

  it('names every loosened rule', () => {
    const looser = parseSpendVaultRules({
      policy: {
        limits: { perRequest: '0.10' },
        allow: { domains: ['*.example.com', 'evil.com'] },
        schedule: { timezone: 'UTC', days: [0, 1], hours: { start: 0, end: 24 } },
      },
    });
    const fields = spendLoosenings(base, looser).map((l) => l.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        'limits.perRequest',
        'limits.daily',
        'allow.domains',
        'deny.payTo',
        'schedule.days',
        'schedule.hours',
        'approvalAbove',
      ]),
    );
  });

  it('asks for approval above the threshold or when the price is unknown', () => {
    expect(needsApproval(base, 1n * USD)).toBe(false);
    expect(needsApproval(base, 1n * USD + 1n)).toBe(true);
    expect(needsApproval(base, undefined)).toBe(true);
    expect(needsApproval(parseSpendVaultRules({}), 10n ** 12n)).toBe(false);
  });
});

describe('microsToDecimal', () => {
  it('formats losses', () => {
    expect(microsToDecimal(-1_500_000n)).toBe('-1.5');
    expect(microsToDecimal(-500_000n)).toBe('-0.5');
    expect(microsToDecimal(2_000_000n)).toBe('2');
  });
});

describe('replaySpend', () => {
  it('counts what a vault would have allowed, held for approval and blocked', () => {
    const rules = parseSpendVaultRules({
      policy: { limits: { daily: '1' }, allow: { domains: ['*.example.com'] } },
      approvalAbove: '0.5',
    });
    const at = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
    const p = (h: number, url: string, usd: number) => ({
      at: at(h),
      url,
      network: 'eip155:8453',
      asset: '0x0',
      payTo: '0x0',
      amountMicros: BigInt(usd * 1_000_000),
    });
    const r = replaySpend(rules, [
      p(1, 'https://a.example.com/x', 0.4),
      p(2, 'https://a.example.com/x', 0.6),
      p(3, 'https://a.example.com/x', 0.2), // $1.20 in 24 h: over the daily limit
      p(4, 'https://evil.io/x', 0.1),
      p(30, 'https://a.example.com/x', 0.2), // the next day
    ]);
    expect(r).toMatchObject({ total: 5, allowed: 2, needingApproval: 1, denied: 2 });
    expect(r.byCode).toEqual({ DAILY_LIMIT: 1, DOMAIN_NOT_ALLOWED: 1 });
    expect(r.allowedMicros).toBe(1_200_000n);
  });
});
