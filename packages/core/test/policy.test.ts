import { describe, expect, it } from 'vitest';
import {
  NETWORKS,
  evaluatePolicies,
  evaluatePolicy,
  hostOf,
  matchDomain,
  parsePolicy,
  rateLimitWindows,
  remainingBudget,
  safeParsePolicy,
  type PaymentIntent,
  type PolicyRulesInput,
  type UsageSnapshot,
} from '../src/index.js';

const USDC_BASE_SEPOLIA = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const PAY_TO = '0x1111111111111111111111111111111111111111';

function intent(over: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    url: 'https://api.weather.example/v1/today',
    network: NETWORKS.baseSepolia,
    asset: USDC_BASE_SEPOLIA,
    payTo: PAY_TO,
    amountMicros: 10_000n, // $0.01
    ...over,
  };
}

const noUsage: UsageSnapshot = { spentMicros: {} };

function run(rules: PolicyRulesInput, i = intent(), usage = noUsage) {
  return evaluatePolicy({ name: 'agent', rules: parsePolicy(rules) }, i, usage);
}

function code(rules: PolicyRulesInput, i = intent(), usage = noUsage): string | undefined {
  const d = run(rules, i, usage);
  return d.allowed ? undefined : d.code;
}

describe('schema', () => {
  it('fills defaults and rejects unknown keys', () => {
    expect(parsePolicy({})).toEqual({ version: 1, limits: {}, allow: {}, deny: {} });
    expect(safeParsePolicy({ limits: { daily: '1' }, extra: true }).success).toBe(false);
    expect(safeParsePolicy({ limits: { daily: '-1' } }).success).toBe(false);
    expect(safeParsePolicy({ limits: { daily: '0.0000001' } }).success).toBe(false);
    expect(safeParsePolicy({ allow: { networks: ['base'] } }).success).toBe(false);
    expect(safeParsePolicy({ allow: { domains: ['https://x.com/path'] } }).success).toBe(false);
    expect(safeParsePolicy({ schedule: { timezone: 'Mars/Olympus' } }).success).toBe(false);
    expect(
      safeParsePolicy({ schedule: { timezone: 'UTC', hours: { start: 9, end: 9 } } }).success,
    ).toBe(false);
  });

  it('normalizes domains', () => {
    expect(parsePolicy({ allow: { domains: [' API.Example.com. '] } }).allow.domains).toEqual([
      'api.example.com',
    ]);
  });
});

describe('domains', () => {
  it('matches exact hosts and subdomain wildcards', () => {
    expect(matchDomain('api.example.com', 'api.example.com')).toBe(true);
    expect(matchDomain('*.example.com', 'a.b.example.com')).toBe(true);
    expect(matchDomain('*.example.com', 'example.com')).toBe(false);
    expect(matchDomain('*.example.com', 'evilexample.com')).toBe(false);
    expect(hostOf('https://API.Example.com.:8443/x')).toBe('api.example.com');
    expect(hostOf('not a url')).toBeUndefined();
    expect(hostOf('http://[::1]:80/')).toBe('::1');
  });

  it('enforces allow and deny lists, deny first', () => {
    expect(code({ allow: { domains: ['*.weather.example', 'api.weather.example'] } })).toBe(
      undefined,
    );
    expect(code({ allow: { domains: ['other.example'] } })).toBe('DOMAIN_NOT_ALLOWED');
    expect(code({ allow: { domains: [] } })).toBe('DOMAIN_NOT_ALLOWED');
    expect(
      code({ allow: { domains: ['api.weather.example'] }, deny: { domains: ['*.example'] } }),
    ).toBe('DOMAIN_DENIED');
    expect(code({}, intent({ url: '::::' }))).toBe('INVALID_URL');
  });
});

describe('networks, assets, recipients', () => {
  it('networks', () => {
    expect(code({ allow: { networks: ['eip155:*'] } })).toBe(undefined);
    expect(code({ allow: { networks: [NETWORKS.solana] } })).toBe('NETWORK_NOT_ALLOWED');
    expect(code({ deny: { networks: ['eip155:84532'] } })).toBe('NETWORK_DENIED');
  });

  it('assets by symbol or address', () => {
    expect(code({ allow: { assets: ['USDC'] } })).toBe(undefined);
    expect(code({ allow: { assets: [USDC_BASE_SEPOLIA.toLowerCase()] } })).toBe(undefined);
    expect(code({ allow: { assets: ['USDC'] } }, intent({ asset: '0xdeadbeef00' }))).toBe(
      'ASSET_NOT_ALLOWED',
    );
    expect(code({ deny: { assets: ['USDC'] } })).toBe('ASSET_DENIED');
  });

  it('recipients', () => {
    expect(code({ allow: { payTo: [PAY_TO.toUpperCase().replace('0X', '0x')] } })).toBe(undefined);
    expect(code({ allow: { payTo: ['0x2222222222222222222222222222222222222222'] } })).toBe(
      'PAYTO_NOT_ALLOWED',
    );
    expect(code({ deny: { payTo: [PAY_TO] } })).toBe('PAYTO_DENIED');
  });

  it('testnet only', () => {
    expect(code({ testnetOnly: true })).toBe(undefined);
    expect(code({ testnetOnly: true }, intent({ network: NETWORKS.base }))).toBe(
      'MAINNET_NOT_ALLOWED',
    );
    expect(code({ testnetOnly: true }, intent({ network: 'eip155:999999' }))).toBe(
      'MAINNET_NOT_ALLOWED',
    );
  });
});

describe('requireBond', () => {
  const bond = (over: Partial<NonNullable<PaymentIntent['bond']>> = {}) => ({
    guaranteeId: 'g1',
    bonded: true,
    bondMicros: 10_000_000_000n, // $10,000
    uptimePct30d: 99.9,
    ...over,
  });

  it('is skipped when the caller did not look up the bond', () => {
    expect(code({ requireBond: {} })).toBe(undefined);
    expect(code({ requireBond: { minUptimePct: 99 } })).toBe(undefined);
  });

  it('refuses endpoints with no guarantee, or one that is not bonded', () => {
    expect(code({ requireBond: {} }, intent({ bond: null }))).toBe('NOT_BONDED');
    expect(code({ requireBond: {} }, intent({ bond: bond({ bonded: false }) }))).toBe('NOT_BONDED');
    expect(code({ requireBond: {} }, intent({ bond: bond() }))).toBe(undefined);
    // Without the rule a missing bond changes nothing.
    expect(code({}, intent({ bond: null }))).toBe(undefined);
  });

  it('checks the bond size', () => {
    expect(code({ requireBond: { minBondUsd: '10000' } }, intent({ bond: bond() }))).toBe(
      undefined,
    );
    expect(code({ requireBond: { minBondUsd: '10000.01' } }, intent({ bond: bond() }))).toBe(
      'BOND_TOO_SMALL',
    );
  });

  it('checks 30-day uptime, refusing APIs with no record yet', () => {
    expect(code({ requireBond: { minUptimePct: 99.9 } }, intent({ bond: bond() }))).toBe(undefined);
    expect(code({ requireBond: { minUptimePct: 99.95 } }, intent({ bond: bond() }))).toBe(
      'UPTIME_TOO_LOW',
    );
    expect(
      code({ requireBond: { minUptimePct: 99 } }, intent({ bond: bond({ uptimePct30d: null }) })),
    ).toBe('UPTIME_TOO_LOW');
  });

  it('validates the rule', () => {
    expect(safeParsePolicy({ requireBond: { minUptimePct: 80 } }).success).toBe(false);
    expect(safeParsePolicy({ requireBond: { other: 1 } }).success).toBe(false);
  });
});

describe('limits', () => {
  it('per request', () => {
    expect(code({ limits: { perRequest: '0.01' } })).toBe(undefined);
    expect(code({ limits: { perRequest: '0.009999' } })).toBe('PER_REQUEST_LIMIT');
  });

  it('rolling windows include the current payment', () => {
    const usage: UsageSnapshot = { spentMicros: { daily: 990_000n, total: 4_990_000n } };
    expect(code({ limits: { daily: '1' } }, intent(), usage)).toBe(undefined);
    expect(code({ limits: { daily: '0.999999' } }, intent(), usage)).toBe('DAILY_LIMIT');
    expect(code({ limits: { total: '5' } }, intent(), usage)).toBe(undefined);
    expect(code({ limits: { total: '4.99' } }, intent(), usage)).toBe('TOTAL_LIMIT');
    expect(code({ limits: { hourly: '0' } })).toBe('HOURLY_LIMIT');
    expect(code({ limits: { weekly: '0' } })).toBe('WEEKLY_LIMIT');
    expect(code({ limits: { monthly: '0' } })).toBe('MONTHLY_LIMIT');
  });

  it('refuses unknown assets when USD limits exist (fail closed)', () => {
    expect(code({ limits: { daily: '100' } }, intent({ amountMicros: undefined }))).toBe(
      'ASSET_NOT_VALUED',
    );
    expect(code({}, intent({ amountMicros: undefined }))).toBe(undefined);
  });

  it('explains the denial', () => {
    const d = run({ limits: { perRequest: '0.005' } });
    expect(d).toMatchObject({ allowed: false, policy: 'agent' });
    if (!d.allowed) expect(d.reason).toContain('$0.01');
  });
});

describe('rate limit and schedule', () => {
  it('rate limit', () => {
    const rules = { rateLimit: { maxRequests: 2, windowSeconds: 60 } };
    expect(code(rules, intent(), { spentMicros: {}, requestCounts: { 60: 1 } })).toBe(undefined);
    expect(code(rules, intent(), { spentMicros: {}, requestCounts: { 60: 2 } })).toBe('RATE_LIMIT');
  });

  it('schedule in a time zone', () => {
    // 2026-06-01 is a Monday. 14:00 UTC = 10:00 in New York (EDT).
    const at = new Date('2026-06-01T14:00:00Z');
    const weekdays9to5 = {
      timezone: 'America/New_York',
      days: [1, 2, 3, 4, 5],
      hours: { start: 9, end: 17 },
    };
    expect(code({ schedule: weekdays9to5 }, intent({ at }))).toBe(undefined);
    expect(code({ schedule: weekdays9to5 }, intent({ at: new Date('2026-06-01T12:00:00Z') }))).toBe(
      'OUTSIDE_SCHEDULE',
    );
    expect(code({ schedule: weekdays9to5 }, intent({ at: new Date('2026-05-31T14:00:00Z') }))).toBe(
      'OUTSIDE_SCHEDULE',
    );
    expect(code({ schedule: { timezone: 'UTC' } }, intent({ at }))).toBe(undefined);
  });
});

describe('multiple policies', () => {
  const project = { name: 'project', rules: parsePolicy({ limits: { daily: '10' } }) };
  const agent = {
    name: 'agent',
    rules: parsePolicy({
      limits: { daily: '1' },
      rateLimit: { maxRequests: 5, windowSeconds: 3600 },
    }),
  };

  it('first denial wins and is attributed', () => {
    const d = evaluatePolicies([project, agent], intent(), { spentMicros: { daily: 995_000n } });
    expect(d).toMatchObject({ allowed: false, code: 'DAILY_LIMIT', policy: 'agent' });
    expect(evaluatePolicies([project, agent], intent(), noUsage)).toEqual({ allowed: true });
  });

  it('reports windows and remaining budget', () => {
    expect(rateLimitWindows([project, agent])).toEqual([3600]);
    expect(remainingBudget([project, agent], { spentMicros: { daily: 400_000n } })).toEqual({
      micros: 600_000n,
      period: 'daily',
    });
    expect(remainingBudget([project, agent], { spentMicros: { daily: 2_000_000n } })?.micros).toBe(
      0n,
    );
    expect(remainingBudget([], noUsage)).toBeUndefined();
  });
});
