import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, createFixture, db, intent, resetDb, startApi, type RunningApi } from './helpers.js';

let api: RunningApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.close();
});
beforeEach(async () => {
  await resetDb();
});

const URL = 'https://api.weather.example/v1/today';
const terms = {
  uptimeTargetBps: 9990,
  p95LatencyMs: 800,
  maxErrorRateBps: 100,
  maxSchemaFailBps: 100,
  payoutMultiple: 10,
  epochCapUsd: '1000',
  minBondUsd: '5000',
  epochSeconds: 3600,
};

/** A registered guarantee on the test intent's URL, with `downMinutes` of 1000 observed. */
async function guarantee(opts: { bondUsd: number; status?: 'ACTIVE' | 'PAUSED'; down?: number }) {
  const p = db();
  const g = await p.guarantee.create({
    data: {
      provider: {
        create: {
          project: { create: { name: 'Weather co' } },
          ownerAddress: '0x3333333333333333333333333333333333333333',
          name: 'Weather co',
        },
      },
      onchainId: 7n,
      name: 'Weather',
      endpointUrl: URL,
      method: 'GET',
      healthUrl: 'https://api.weather.example/bonded/health',
      terms,
      signerAddress: '0x4444444444444444444444444444444444444444',
      status: opts.status ?? 'ACTIVE',
      bondMicros: BigInt(opts.bondUsd) * 1_000_000n,
    },
  });
  if (opts.down !== undefined) {
    await p.epochResult.create({
      data: {
        guaranteeId: g.id,
        epoch: 1,
        minutesObserved: 1000,
        downMinutes: opts.down,
        errorRateBps: 0,
        schemaFailBps: 0,
        breached: false,
        breaches: [],
      },
    });
  }
  return g;
}

async function authorize(agentKey: string, extra: Record<string, unknown> = {}) {
  return (await call(api, 'POST', '/v1/agent/authorize', agentKey, intent(0.05, extra))).json;
}

describe('only pay bonded APIs', () => {
  it('refuses endpoints with no guarantee', async () => {
    const f = await createFixture({ agentPolicy: { requireBond: {} } });
    expect(await authorize(f.agentKey)).toMatchObject({
      authorized: false,
      code: 'NOT_BONDED',
    });
  });

  it('pays bonded endpoints, and refuses paused or under-bonded ones', async () => {
    const f = await createFixture({ projectPolicy: { requireBond: {} } });
    const g = await guarantee({ bondUsd: 10_000 });
    expect(await authorize(f.agentKey)).toMatchObject({ authorized: true });
    // The query string does not matter; the method does.
    expect(await authorize(f.agentKey, { url: `${URL}?city=oslo` })).toMatchObject({
      authorized: true,
    });
    expect(await authorize(f.agentKey, { method: 'POST' })).toMatchObject({
      code: 'NOT_BONDED',
    });

    await db().guarantee.update({ where: { id: g.id }, data: { status: 'PAUSED' } });
    expect(await authorize(f.agentKey)).toMatchObject({ code: 'NOT_BONDED' });
    await db().guarantee.update({
      where: { id: g.id },
      data: { status: 'ACTIVE', bondMicros: 4_000_000_000n },
    });
    expect(await authorize(f.agentKey)).toMatchObject({ code: 'NOT_BONDED' });
  });

  it('checks the minimum bond and 30-day uptime', async () => {
    const f = await createFixture({
      agentPolicy: { requireBond: { minBondUsd: '20000', minUptimePct: 99.5 } },
    });
    const g = await guarantee({ bondUsd: 10_000 });
    expect(await authorize(f.agentKey)).toMatchObject({ code: 'BOND_TOO_SMALL' });
    await db().guarantee.update({ where: { id: g.id }, data: { bondMicros: 25_000_000_000n } });
    // No measured record yet.
    expect(await authorize(f.agentKey)).toMatchObject({ code: 'UPTIME_TOO_LOW' });
  });

  it('accepts a good record and refuses a poor one', async () => {
    const f = await createFixture({ agentPolicy: { requireBond: { minUptimePct: 99.5 } } });
    const g = await guarantee({ bondUsd: 10_000, down: 2 }); // 99.8%
    expect(await authorize(f.agentKey)).toMatchObject({ authorized: true });
    await db().epochResult.updateMany({ where: { guaranteeId: g.id }, data: { downMinutes: 10 } });
    expect(await authorize(f.agentKey)).toMatchObject({ code: 'UPTIME_TOO_LOW' });
  });

  it('is enforced by a sealed spend vault', async () => {
    const f = await createFixture();
    await db().vault.create({
      data: {
        projectId: f.projectId,
        agentId: f.agentId,
        name: 'bonded only',
        kind: 'SPEND',
        rules: { policy: { requireBond: {} } },
        sealedAt: new Date(Date.now() - 1000),
        sealedUntil: new Date(Date.now() + 86_400_000),
      },
    });
    expect(await authorize(f.agentKey)).toMatchObject({
      authorized: false,
      code: 'NOT_BONDED',
    });
    await guarantee({ bondUsd: 10_000 });
    expect(await authorize(f.agentKey)).toMatchObject({ authorized: true });
  });
});
