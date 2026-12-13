import {
  computeEpoch,
  monitorAuthMessage,
  probeMessage,
  type EpochInputs,
  type ProbeReport,
} from '@aetherpay/core';
import { recoverMessageAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { Monitor, paidProbeDue, type Target } from '../src/monitor.js';

const account = privateKeyToAccount(generatePrivateKey());
const settlement: Hex = `0x${'44'.repeat(20)}`;
const T0 = Date.parse('2026-12-01T10:00:00Z');

const target: Target = {
  guaranteeId: '9',
  endpointUrl: 'https://api.seller.test/v1/forecast',
  method: 'GET',
  healthUrl: 'https://api.seller.test/bonded/health',
  responseSchema: { type: 'object', required: ['temp'] },
  p95LatencyMs: 800,
};

function fakeApi(opts: { healthStatus: number }) {
  const posted: { monitor: string; region: string; probes: ProbeReport[] }[] = [];
  const authed: boolean[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.host === 'api.seller.test') {
      return new Response('{}', { status: opts.healthStatus });
    }
    const h = new Headers(init?.headers);
    const signer = await recoverMessageAddress({
      message: monitorAuthMessage(
        init?.method ?? 'GET',
        url.pathname,
        Number(h.get('x-monitor-time')),
      ),
      signature: h.get('x-monitor-signature') as Hex,
    });
    authed.push(signer === account.address);
    if (url.pathname === '/v1/monitor/targets') return Response.json({ targets: [target] });
    if (url.pathname === '/v1/monitor/probes') {
      const body = JSON.parse(init?.body as string) as (typeof posted)[number];
      posted.push(body);
      return Response.json({ ok: true, accepted: body.probes.length, rejected: [] });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { f, posted, authed };
}

describe('monitor', () => {
  it('makes one paid call per guarantee every 10 minutes', () => {
    const due = Array.from({ length: 30 }, (_, i) => paidProbeDue('9', T0 + i * 60_000));
    expect(due.filter(Boolean)).toHaveLength(3);
  });

  it('reports signed health probes, and paid ones when due', async () => {
    const api = fakeApi({ healthStatus: 503 });
    const paid: string[] = [];
    const monitor = new Monitor({
      account,
      region: 'eu-west',
      apiUrl: 'https://api.test',
      chainId: 84532,
      settlement,
      fetch: api.f,
      paidFetch: (url) => {
        paid.push(url);
        return Promise.resolve(Response.json({ temp: 3 }));
      },
      now: () => T0 + 5_000,
    });
    for (let i = 0; i < 10; i++) await monitor.probeMinute(T0 + i * 60_000);
    expect(api.authed.every(Boolean)).toBe(true);
    expect(paid).toHaveLength(1);
    const probes = api.posted.flatMap((b) => b.probes);
    expect(probes.filter((p) => p.kind === 'health')).toHaveLength(10);
    const health = probes.find((p) => p.kind === 'health');
    expect(health).toMatchObject({ ok: false, status: 503, latencyMs: null });
    const paidProbe = probes.find((p) => p.kind === 'paid');
    expect(paidProbe).toMatchObject({ ok: true, status: 200, schemaOk: true });
    for (const p of probes) {
      const { signature, ...body } = p;
      const signer = await recoverMessageAddress({
        message: probeMessage('eu-west', body),
        signature: signature as Hex,
      });
      expect(signer).toBe(account.address);
    }
  });

  it('signs only a root it can reproduce from inputs that include its own probes', async () => {
    const api = fakeApi({ healthStatus: 503 });
    const monitor = new Monitor({
      account,
      region: 'eu-west',
      apiUrl: 'https://api.test',
      chainId: 84532,
      settlement,
      fetch: api.f,
      now: () => T0 + 5_000,
    });
    for (let i = 0; i < 60; i++) await monitor.probeMinute(T0 + i * 60_000);
    const regions = ['us-east', 'eu-west', 'ap-south'];
    const inputs: EpochInputs = {
      guaranteeId: 'g1',
      onchainId: '9',
      epoch: Math.floor(T0 / 3_600_000),
      terms: {
        uptimeTargetBps: 9990,
        p95LatencyMs: 800,
        maxErrorRateBps: 100,
        maxSchemaFailBps: 100,
        payoutMultiple: 10,
        epochCapUsd: '1000',
        minBondUsd: '5000',
        epochSeconds: 3600,
      },
      activeRegions: 3,
      priorMonthDownMinutes: 0,
      maintenance: [],
      probes: regions.flatMap((region) =>
        Array.from({ length: 60 }, (_, i) => ({
          region,
          at: T0 + i * 60_000,
          kind: 'health' as const,
          ok: false,
          status: 503,
          latencyMs: null,
          schemaOk: null,
        })),
      ),
      receipts: [
        {
          buyer: account.address.toLowerCase(),
          at: T0 + 55 * 60_000,
          amountMicros: '1000000',
          status: 503,
          schemaOk: false,
          providerSigned: true,
        },
      ],
    };
    const { tree, outcome } = computeEpoch(inputs);
    const root = {
      guaranteeId: 'g1',
      onchainId: '9',
      epoch: inputs.epoch,
      root: tree.root,
      total: tree.total.toString(),
      coveredVolume: outcome.coveredMicros.toString(),
    };
    expect(tree.total).toBe(10_000_000n);
    expect(monitor.check(root, inputs)).toBeNull();
    expect(monitor.check({ ...root, total: '99' }, inputs)).toBe('payout total differs');

    // The aggregator flipped one of our failures to a success.
    const tampered = {
      ...inputs,
      probes: inputs.probes.map((p) =>
        p.region === 'eu-west' && p.at === T0 + 7 * 60_000 ? { ...p, ok: true, status: 200 } : p,
      ),
    };
    expect(monitor.check(root, tampered)).toMatch(/was changed/);
    const dropped = { ...inputs, probes: inputs.probes.filter((p) => p.region !== 'eu-west') };
    expect(monitor.check(root, dropped)).toMatch(/missing our health probe/);
  });
});
