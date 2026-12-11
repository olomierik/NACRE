import { describe, expect, it, vi } from 'vitest';
import type { FacilitatorClient } from '@x402/core/server';
import {
  SettleError,
  VerifyError,
  type PaymentPayload,
  type PaymentRequirements,
  type SettleResponse,
  type SupportedResponse,
  type VerifyResponse,
} from '@x402/core/types';
import {
  FacilitatorStats,
  NoFacilitatorError,
  SmartFacilitatorRouter,
  feeFor,
  isRefusedBeforeSend,
  parseFacilitatorList,
  paymentKey,
  type FacilitatorEndpoint,
} from '../src/index.js';

const NET = 'eip155:84532' as const;
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

const requirements: PaymentRequirements = {
  scheme: 'exact',
  network: NET,
  asset: USDC,
  amount: '1000000', // $1
  payTo: '0x1111111111111111111111111111111111111111',
  maxTimeoutSeconds: 60,
  extra: {},
};

function payload(sig = '0xsig'): PaymentPayload {
  return {
    x402Version: 2,
    resource: { url: 'https://api.example.com/x' },
    accepted: requirements,
    payload: { signature: sig },
  };
}

const supported = (network: `${string}:${string}` = NET): SupportedResponse => ({
  kinds: [{ x402Version: 2, scheme: 'exact', network }],
  extensions: [],
  signers: { 'eip155:*': ['0xfac'] },
});

interface FakeOpts {
  latency?: number;
  verify?: () => VerifyResponse;
  settle?: () => SettleResponse;
  network?: `${string}:${string}`;
}

class Clock {
  t = 1_000_000;
  now = () => this.t;
}

function fake(clock: Clock, opts: FakeOpts = {}) {
  const calls = { verify: 0, settle: 0, supported: 0 };
  const client: FacilitatorClient = {
    verify: vi.fn(() => {
      calls.verify++;
      clock.t += opts.latency ?? 100;
      return Promise.resolve(opts.verify ? opts.verify() : { isValid: true, payer: '0xpayer' });
    }),
    settle: vi.fn(() => {
      calls.settle++;
      clock.t += opts.latency ?? 100;
      return Promise.resolve(
        opts.settle
          ? opts.settle()
          : { success: true, transaction: '0xtx', network: NET, payer: '0xpayer' },
      );
    }),
    getSupported: vi.fn(() => {
      calls.supported++;
      return Promise.resolve(supported(opts.network));
    }),
  };
  return { client, calls };
}

function router(clock: Clock, endpoints: FacilitatorEndpoint[], extra = {}) {
  return new SmartFacilitatorRouter({ facilitators: endpoints, now: clock.now, ...extra });
}

const throwing = (err: unknown) => () => {
  throw err;
};

describe('construction', () => {
  it('validates the facilitator list', () => {
    expect(() => new SmartFacilitatorRouter({ facilitators: [] })).toThrow();
    const c = new Clock();
    const a = fake(c).client;
    expect(() =>
      router(c, [
        { id: 'a', client: a },
        { id: 'a', client: a },
      ]),
    ).toThrow(/Duplicate/);
    expect(() => router(c, [{ id: 'a' }])).toThrow(/url or a client/);
    expect(() =>
      router(c, [{ id: 'a', url: 'https://f.example', headers: { A: 'b' } }]),
    ).not.toThrow();
  });
});

describe('getSupported', () => {
  it('unions kinds and signers, tolerates failures, caches', async () => {
    const c = new Clock();
    const a = fake(c);
    const b = fake(c, { network: 'eip155:8453' });
    const broken: FacilitatorClient = {
      ...fake(c).client,
      getSupported: () => Promise.reject(new Error('down')),
    };
    const r = router(c, [
      { id: 'a', client: a.client },
      { id: 'b', client: b.client },
      { id: 'x', client: broken },
    ]);
    const s = await r.getSupported();
    expect(s.kinds.map((k) => k.network).sort()).toEqual(['eip155:8453', NET]);
    expect(s.signers['eip155:*']).toEqual(['0xfac']);
    await r.getSupported();
    expect(a.calls.supported).toBe(1);
    c.t += 300_001;
    await r.getSupported();
    expect(a.calls.supported).toBe(2);
  });

  it('throws when nobody answers', async () => {
    const c = new Clock();
    const broken: FacilitatorClient = {
      ...fake(c).client,
      getSupported: () => Promise.reject(new Error('down')),
    };
    await expect(router(c, [{ id: 'x', client: broken }]).getSupported()).rejects.toThrow(
      NoFacilitatorError,
    );
  });

  it('serves a stale answer during an outage', async () => {
    const c = new Clock();
    let up = true;
    const client: FacilitatorClient = {
      ...fake(c).client,
      getSupported: () => (up ? Promise.resolve(supported()) : Promise.reject(new Error('down'))),
    };
    const r = router(c, [{ id: 'a', client }]);
    await r.getSupported();
    up = false;
    c.t += 400_000;
    expect((await r.getSupported()).kinds).toHaveLength(1);
  });
});

describe('selection', () => {
  it('only routes to facilitators that support the network', async () => {
    const c = new Clock();
    const mainnetOnly = fake(c, { network: 'eip155:8453' });
    const testnet = fake(c);
    const r = router(c, [
      { id: 'main', client: mainnetOnly.client },
      { id: 'test', client: testnet.client },
    ]);
    await r.verify(payload(), requirements);
    expect(testnet.calls.verify).toBe(1);
    expect(mainnetOnly.calls.verify).toBe(0);
    await expect(r.verify(payload(), { ...requirements, network: 'eip155:137' })).rejects.toThrow(
      NoFacilitatorError,
    );
  });

  it('respects per-endpoint network restrictions', async () => {
    const c = new Clock();
    const a = fake(c);
    const r = router(c, [{ id: 'a', client: a.client, networks: ['solana:*'] }]);
    await expect(r.verify(payload(), requirements)).rejects.toThrow(NoFacilitatorError);
  });

  it('cheapest picks the lowest fee for this amount', async () => {
    const c = new Clock();
    const flat = fake(c);
    const pct = fake(c);
    const r = router(
      c,
      [
        { id: 'flat', client: flat.client, fee: { flatUsd: '0.02' } },
        { id: 'pct', client: pct.client, fee: { bps: 100 } }, // 1% of $1 = $0.01
      ],
      { strategy: 'cheapest' },
    );
    const preview = await r.preview(2, requirements);
    expect(preview.map((p) => p.facilitatorId)).toEqual(['pct', 'flat']);
    expect(preview[0]?.feeMicros).toBe(10_000n);
    // At $10 the flat fee is cheaper.
    const big = await r.preview(2, { ...requirements, amount: '10000000' });
    expect(big[0]?.facilitatorId).toBe('flat');
  });

  it('fastest learns latency', async () => {
    const c = new Clock();
    const slow = fake(c, { latency: 900 });
    const quick = fake(c, { latency: 50 });
    const r = router(
      c,
      [
        { id: 'slow', client: slow.client },
        { id: 'quick', client: quick.client },
      ],
      {
        strategy: 'fastest',
        maxVerifyAttempts: 1,
      },
    );
    // Before any data the configured order wins the tie.
    await r.verify(payload('1'), requirements);
    expect(slow.calls.verify).toBe(1);
    // Seed: quick is fast and has a track record.
    r.seedStats('quick', { successRate: 1, latencyMs: 50, samples: 10 });
    await r.verify(payload('2'), requirements);
    expect(quick.calls.verify).toBe(1);
  });

  it('priority strategy keeps configured order', async () => {
    const c = new Clock();
    const a = fake(c);
    const b = fake(c);
    const r = router(
      c,
      [
        { id: 'a', client: a.client, priority: 2 },
        { id: 'b', client: b.client, priority: 1 },
      ],
      {
        strategy: 'priority',
      },
    );
    expect((await r.preview(2, requirements)).map((p) => p.facilitatorId)).toEqual(['b', 'a']);
  });

  it('custom weights and unknown assets (fee 0)', async () => {
    const c = new Clock();
    const a = fake(c);
    const r = router(c, [{ id: 'a', client: a.client, fee: { bps: 50 } }], {
      strategy: { fee: 1, latency: 0, reliability: 0 },
    });
    const p = await r.preview(2, { ...requirements, asset: '0xunknown' });
    expect(p[0]?.feeMicros).toBe(0n);
  });
});

describe('verify failover', () => {
  it('moves on after transport errors and reports observations', async () => {
    const c = new Clock();
    const bad = fake(c, { verify: throwing(new Error('502 bad gateway')) });
    const good = fake(c);
    const observations: unknown[] = [];
    const r = router(
      c,
      [
        { id: 'bad', client: bad.client },
        { id: 'good', client: good.client },
      ],
      {
        onObservation: (o: unknown) => observations.push(o),
      },
    );
    await expect(r.verify(payload(), requirements)).resolves.toMatchObject({ isValid: true });
    expect(r.facilitatorFor(payload())).toBe('good');
    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ facilitatorId: 'bad', operation: 'verify', ok: false }),
        expect.objectContaining({ facilitatorId: 'good', operation: 'verify', ok: true }),
      ]),
    );
  });

  it('does not fail over on a VerifyError (invalid payment)', async () => {
    const c = new Clock();
    const verdict = new VerifyError(400, { isValid: false, invalidReason: 'insufficient_funds' });
    const a = fake(c, { verify: throwing(verdict) });
    const b = fake(c);
    const r = router(c, [
      { id: 'a', client: a.client },
      { id: 'b', client: b.client },
    ]);
    await expect(r.verify(payload(), requirements)).rejects.toBe(verdict);
    expect(b.calls.verify).toBe(0);
    expect(r.health().find((h) => h.id === 'a')?.consecutiveFailures).toBe(0);
  });

  it('caps attempts and rethrows the last error', async () => {
    const c = new Clock();
    const fs = [1, 2, 3, 4].map(() => fake(c, { verify: throwing(new Error('boom')) }));
    const r = router(
      c,
      fs.map((f, i) => ({ id: `f${i}`, client: f.client })),
    );
    await expect(r.verify(payload(), requirements)).rejects.toThrow('boom');
    expect(fs.reduce((n, f) => n + f.calls.verify, 0)).toBe(3);
  });

  it('survives a throwing observation hook', async () => {
    const c = new Clock();
    const a = fake(c);
    const r = router(c, [{ id: 'a', client: a.client }], {
      onObservation: () => {
        throw new Error('hook');
      },
    });
    await expect(r.verify(payload(), requirements)).resolves.toBeTruthy();
  });
});

describe('settle', () => {
  it('sticks to the facilitator that verified', async () => {
    const c = new Clock();
    const a = fake(c);
    const b = fake(c);
    const r = router(
      c,
      [
        { id: 'a', client: a.client, fee: { flatUsd: '0.5' } },
        { id: 'b', client: b.client },
      ],
      {
        strategy: 'cheapest',
      },
    );
    // Force verify onto "a" by making b fail once.
    (b.client.verify as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('blip'));
    r.seedStats('a', { successRate: 1, latencyMs: 10, samples: 50 });
    const p = payload('sticky');
    // cheapest ranks b first; b blips; a verifies.
    await r.verify(p, requirements);
    expect(r.facilitatorFor(p)).toBe('a');
    await r.settle(p, requirements);
    expect(a.calls.settle).toBe(1);
    expect(b.calls.settle).toBe(0);
  });

  it('never fails over after a timeout or 5xx (indeterminate)', async () => {
    const c = new Clock();
    const a = fake(c, { settle: throwing(new Error('Facilitator settle timed out')) });
    const b = fake(c);
    const r = router(c, [
      { id: 'a', client: a.client },
      { id: 'b', client: b.client },
    ]);
    await expect(r.settle(payload(), requirements)).rejects.toThrow('timed out');
    expect(b.calls.settle).toBe(0);
  });

  it('never fails over on a SettleError', async () => {
    const c = new Clock();
    const err = new SettleError(400, {
      success: false,
      errorReason: 'nonce_used',
      transaction: '',
      network: NET,
    });
    const a = fake(c, { settle: throwing(err) });
    const b = fake(c);
    const r = router(c, [
      { id: 'a', client: a.client },
      { id: 'b', client: b.client },
    ]);
    await expect(r.settle(payload(), requirements)).rejects.toBe(err);
    expect(b.calls.settle).toBe(0);
  });

  it('fails over only when the connection was refused before sending', async () => {
    const c = new Clock();
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
    const a = fake(c, { settle: throwing(refused) });
    const b = fake(c);
    const r = router(c, [
      { id: 'a', client: a.client },
      { id: 'b', client: b.client },
    ]);
    await expect(r.settle(payload(), requirements)).resolves.toMatchObject({ success: true });
    expect(b.calls.settle).toBe(1);
    expect(r.facilitatorFor(payload())).toBe('b');
  });

  it('records unsuccessful settle responses as failures', async () => {
    const c = new Clock();
    const a = fake(c, {
      settle: () => ({ success: false, errorReason: 'x', transaction: '', network: NET }),
    });
    const r = router(c, [{ id: 'a', client: a.client }]);
    await r.settle(payload(), requirements);
    expect(r.health()[0]?.consecutiveFailures).toBe(1);
  });

  it('sticky entries expire', async () => {
    const c = new Clock();
    const a = fake(c);
    const r = router(c, [{ id: 'a', client: a.client }], { stickyTtlMs: 1000 });
    await r.verify(payload(), requirements);
    c.t += 2000;
    expect(r.facilitatorFor(payload())).toBeUndefined();
  });
});

describe('circuit breaker', () => {
  it('opens after repeated failures, routes around, then half-opens', async () => {
    const c = new Clock();
    let healthy = false;
    const flaky = fake(c, {
      verify: () => {
        if (!healthy) throw new Error('down');
        return { isValid: true };
      },
    });
    const backup = fake(c);
    const r = router(
      c,
      [
        { id: 'flaky', client: flaky.client, priority: 0 },
        { id: 'backup', client: backup.client, priority: 1 },
      ],
      {
        strategy: 'priority',
        breaker: { failureThreshold: 2, cooldownMs: 10_000 },
      },
    );
    await r.verify(payload('1'), requirements);
    await r.verify(payload('2'), requirements);
    expect(r.health()[0]?.state).toBe('open');
    const before = flaky.calls.verify;
    await r.verify(payload('3'), requirements);
    expect(flaky.calls.verify).toBe(before); // skipped while open
    c.t += 10_001;
    expect(r.health()[0]?.state).toBe('half-open');
    healthy = true;
    await r.verify(payload('4'), requirements);
    expect(r.health()[0]?.state).toBe('closed');
  });

  it('uses the soonest-reopening facilitator when all circuits are open', async () => {
    const c = new Clock();
    const a = fake(c, { verify: throwing(new Error('down')) });
    const r = router(c, [{ id: 'a', client: a.client }], {
      breaker: { failureThreshold: 1, cooldownMs: 60_000 },
    });
    await expect(r.verify(payload('1'), requirements)).rejects.toThrow();
    expect(r.health()[0]?.state).toBe('open');
    await expect(r.verify(payload('2'), requirements)).rejects.toThrow('down');
    expect(a.calls.verify).toBe(2);
  });
});

describe('FacilitatorStats', () => {
  it('doubles cool-down after a failed trial, capped', () => {
    const s = new FacilitatorStats({ failureThreshold: 1, cooldownMs: 1000, maxCooldownMs: 3000 });
    s.record(false, 10, 0);
    expect(s.state(500)).toBe('open');
    expect(s.available(1000)).toBe(true);
    s.beginCall(1000);
    expect(s.available(1000)).toBe(false); // one trial at a time
    s.record(false, 10, 1000);
    expect(s.reopensAt()).toBe(3000);
    s.record(false, 10, 3000);
    expect(s.reopensAt()).toBe(6000);
    s.record(false, 10, 6000);
    expect(s.reopensAt()).toBe(9000); // capped at 3000ms
    s.record(true, 10, 9000);
    expect(s.state(9000)).toBe('closed');
  });

  it('success rate uses a prior and a window', () => {
    const s = new FacilitatorStats();
    expect(s.successRate()).toBeCloseTo(0.9);
    for (let i = 0; i < 60; i++) s.record(false, 1, i);
    expect(s.successRate()).toBeCloseTo(1.8 / 52);
    expect(s.health(0).calls).toBe(60);
  });
});

describe('helpers', () => {
  it('feeFor', () => {
    expect(feeFor(undefined, 1_000_000n)).toBe(0n);
    expect(feeFor({ flatUsd: '0.001', bps: 25 }, 1_000_000n)).toBe(1_000n + 2_500n);
  });

  it('isRefusedBeforeSend', () => {
    expect(isRefusedBeforeSend({ cause: { cause: { code: 'ENOTFOUND' } } })).toBe(true);
    expect(isRefusedBeforeSend({ code: 'ECONNRESET' })).toBe(false);
    expect(isRefusedBeforeSend(new Error('x'))).toBe(false);
  });

  it('paymentKey is stable and payload-specific', () => {
    expect(paymentKey(payload('a'))).toBe(paymentKey(payload('a')));
    expect(paymentKey(payload('a'))).not.toBe(paymentKey(payload('b')));
  });

  it('parseFacilitatorList', () => {
    const list = parseFacilitatorList(
      JSON.stringify([
        {
          id: 'x',
          url: 'https://f.example',
          name: 'X',
          fee: { bps: 10 },
          networks: ['eip155:*'],
          priority: 1,
          timeoutMs: 5000,
        },
      ]),
    );
    expect(list[0]).toMatchObject({ id: 'x', fee: { bps: 10 }, priority: 1 });
    expect(() => parseFacilitatorList('{}')).toThrow();
    expect(() => parseFacilitatorList('[1]')).toThrow();
    expect(() => parseFacilitatorList('[{"id":"x"}]')).toThrow();
    expect(() => parseFacilitatorList('[{"id":"x","url":"http://evil.example"}]')).toThrow(/https/);
    expect(parseFacilitatorList('[{"id":"x","url":"http://localhost:4022"}]')).toHaveLength(1);
  });
});
