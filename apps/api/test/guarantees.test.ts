import {
  BUYER_RECEIPT_TYPES,
  buyerReceiptMessage,
  EPOCH_ROOT_TYPES,
  epochOf,
  epochStart,
  monitorAuthMessage,
  probeMessage,
  PROVIDER_RECEIPT_TYPES,
  providerReceiptMessage,
  receiptDomain,
  settlementDomain,
  verifyMerkleProof,
  payoutLeaf,
  type GuaranteeTermsInput,
} from '@aetherpay/core';
import { runGuaranteeTick, type BondedChain, type EpochChainState } from '@aetherpay/db';
import type { Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, createFixture, db, resetDb, startApi, type RunningApi } from './helpers.js';

const h = (byte: string, n: number): Hex => `0x${byte.repeat(n)}`;
const HOUR = 3_600_000;
const E0 = epochOf(Date.parse('2026-12-01T10:00:00Z'), 3600);
const E0_START = epochStart(E0, 3600).getTime();
const clock = { now: E0_START + HOUR + 60_000 };
const now = () => new Date(clock.now);

const deployment = {
  chainId: 84532,
  usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Hex,
  registry: h('11', 20),
  bondVault: h('22', 20),
  monitorStaking: h('33', 20),
  settlement: h('44', 20),
  disputeCourt: h('55', 20),
};

const providerKey = generatePrivateKey();
const providerAcct = privateKeyToAccount(providerKey);
const signer = privateKeyToAccount(generatePrivateKey());
const payTo = privateKeyToAccount(generatePrivateKey()).address;
const acct = () => privateKeyToAccount(generatePrivateKey());
const buyers = [acct(), acct(), acct(), acct(), acct()] as const;
const monitors = [
  { region: 'us-east', acct: acct() },
  { region: 'eu-west', acct: acct() },
  { region: 'ap-south', acct: acct() },
] as const;

const terms: GuaranteeTermsInput = {
  uptimeTargetBps: 9990,
  p95LatencyMs: 800,
  maxErrorRateBps: 100,
  payoutMultiple: 10,
  epochCapUsd: '1000',
  minBondUsd: '5000',
};

function fakeChain() {
  const transfers = new Map<string, { from: string; to: string; value: bigint }[]>();
  const states = new Map<string, EpochChainState>();
  const calls: { fn: string; args: unknown }[] = [];
  const chain: BondedChain = {
    deployment,
    usdcTransfers: (tx) => Promise.resolve(transfers.get(tx.toLowerCase()) ?? null),
    bondOf: () => Promise.resolve(10_000_000_000n),
    signerOf: () => Promise.resolve(signer.address),
    providerOf: () => Promise.resolve(providerAcct.address),
    isPaused: () => Promise.resolve(false),
    maintenanceWindows: () => Promise.resolve([]),
    getTerms: () => Promise.reject(new Error('not used')),
    epochState: (id, epoch) =>
      Promise.resolve(states.get(`${String(id)}:${String(epoch)}`) ?? 'none'),
    claimed: () => Promise.resolve(false),
    registeredIn: () => Promise.resolve(null),
    writer: {
      address: h('99', 20),
      submitRoot: (a) => {
        calls.push({ fn: 'submitRoot', args: a });
        states.set(`${String(a.onchainId)}:${String(a.epoch)}`, 'challenge');
        return Promise.resolve(h('a1', 32));
      },
      finalize: (id, epoch) => {
        calls.push({ fn: 'finalize', args: { id, epoch } });
        states.set(`${String(id)}:${String(epoch)}`, 'finalized');
        return Promise.resolve(h('a2', 32));
      },
      claim: (a) => {
        calls.push({ fn: 'claim', args: a });
        return Promise.resolve(h('a3', 32));
      },
    },
  };
  return { chain, transfers, states, calls };
}

let api: RunningApi;
let fake: ReturnType<typeof fakeChain>;
let guaranteeId: string;
let serverKey: string;

async function monitorCall(
  m: (typeof monitors)[number],
  method: string,
  path: string,
  body?: unknown,
) {
  const t = Math.floor(clock.now / 1000);
  const sig = await m.acct.signMessage({ message: monitorAuthMessage(method, path, t) });
  const res = await fetch(`${api.url}${path}`, {
    method,
    headers: {
      'X-Monitor-Address': m.acct.address,
      'X-Monitor-Time': String(t),
      'X-Monitor-Signature': sig,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

let txN = 0;
async function receipt(
  buyer: (typeof buyers)[number],
  at: number,
  status: number,
  opts: { pay?: boolean; providerSigns?: boolean } = {},
) {
  txN++;
  const paymentTx: Hex = `0x${txN.toString(16).padStart(64, '0')}`;
  const amount = 1_000_000n; // $1 per call
  if (opts.pay !== false) {
    fake.transfers.set(paymentTx, [{ from: buyer.address, to: payTo, value: amount }]);
  }
  const domain = receiptDomain(84532, deployment.registry);
  const base = {
    guaranteeId: '1',
    requestHash: h('ee', 32),
    paymentTx,
    amount: amount.toString(),
    status,
    schemaOk: status < 500,
  };
  let provider = null;
  if (opts.providerSigns !== false) {
    const body = { ...base, servedAt: at + 900, serverMs: 850 };
    const signature = await signer.signTypedData({
      domain,
      types: PROVIDER_RECEIPT_TYPES,
      primaryType: 'ProviderReceipt',
      message: providerReceiptMessage(body),
    });
    provider = { ...body, signature };
  }
  const r = { ...base, buyer: buyer.address, tStart: at, tEnd: at + 1000 };
  const buyerSig = await buyer.signTypedData({
    domain,
    types: BUYER_RECEIPT_TYPES,
    primaryType: 'BuyerReceipt',
    message: buyerReceiptMessage(r, provider?.signature ?? null),
  });
  return { ...r, provider, buyerSig };
}

beforeAll(async () => {
  fake = fakeChain();
  api = await startApi([], { bondedChain: fake.chain, now, dashboardUrl: 'https://privex.test' });
});
afterAll(async () => {
  await api.close();
});

beforeEach(async () => {
  await resetDb();
  clock.now = E0_START + HOUR + 60_000;
  const f = await createFixture();
  serverKey = f.serverKey;
  const p = db();
  await p.project.update({ where: { id: f.projectId }, data: { payToEvm: payTo } });
  const provider = await p.provider.create({
    data: { projectId: f.projectId, ownerAddress: providerAcct.address, name: 'Weather Co' },
  });
  const g = await p.guarantee.create({
    data: {
      providerId: provider.id,
      onchainId: 1n,
      name: 'Forecast API',
      endpointUrl: 'https://api.weather.test/v1/forecast',
      healthUrl: 'https://api.weather.test/bonded/health',
      terms: { ...terms, maxSchemaFailBps: 100, epochSeconds: 3600 },
      signerAddress: signer.address,
      status: 'ACTIVE',
      bondMicros: 10_000_000_000n,
      createdAt: new Date(E0_START - 10 * HOUR),
    },
  });
  guaranteeId = g.id;
  await p.provider.create({
    data: {
      project: { create: { name: 'Draft co' } },
      ownerAddress: providerAcct.address,
      name: 'Draft co',
      guarantees: {
        create: {
          name: 'Unregistered',
          endpointUrl: 'https://draft.test/x',
          healthUrl: 'https://draft.test/bonded/health',
          terms: { ...terms, maxSchemaFailBps: 100, epochSeconds: 3600 },
          signerAddress: signer.address,
        },
      },
    },
  });
  await p.monitor.createMany({
    data: monitors.map((m) => ({
      address: m.acct.address.toLowerCase(),
      region: m.region,
      operator: 'team',
    })),
  });
});

describe('guarantee lookups', () => {
  it('lists registered guarantees with their bond and finds one by URL', async () => {
    const all = await call(api, 'GET', '/v1/guarantees', undefined);
    const list = all.json.guarantees as {
      id: string;
      bonded: boolean;
      bondUsd: string;
      terms: { uptimePct: string };
    }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: guaranteeId,
      bonded: true,
      bondUsd: '10000',
      terms: { uptimePct: '99.9' },
    });

    const byUrl = await call(
      api,
      'GET',
      `/v1/guarantees?url=${encodeURIComponent('https://api.weather.test/v1/forecast/?q=1')}`,
      undefined,
    );
    expect((byUrl.json.guarantees as unknown[]).length).toBe(1);
    const none = await call(
      api,
      'GET',
      `/v1/guarantees?url=${encodeURIComponent('https://draft.test/x')}`,
      undefined,
    );
    expect(none.json.guarantees).toEqual([]);

    const one = await call(api, 'GET', '/v1/guarantees/1', undefined);
    expect(one.json.name).toBe('Forecast API');
    const rel = await call(
      api,
      'GET',
      `/v1/guarantees/${guaranteeId}/reliability?range=7d`,
      undefined,
    );
    expect(rel.json).toMatchObject({ range: '7d', summary: null, epochs: [] });
    expect((await call(api, 'GET', '/v1/guarantees/nope', undefined)).status).toBe(404);
  });
});

describe('receipts', () => {
  it('accepts signed, paid receipts once and refuses the rest', async () => {
    const at = E0_START + 30 * 60_000;
    const good = await receipt(buyers[0], at, 200);
    const unpaid = await receipt(buyers[1], at, 200, { pay: false });
    const tampered = { ...(await receipt(buyers[2], at, 503)), status: 200 };
    const r = await call(api, 'POST', '/v1/receipts', undefined, {
      receipts: [good, unpaid, tampered],
    });
    expect(r.status).toBe(200);
    expect(r.json.accepted).toBe(1);
    expect((r.json.rejected as { index: number; reason: string }[]).map((x) => x.index)).toEqual([
      1, 2,
    ]);

    const again = await call(api, 'POST', '/v1/receipts', undefined, { receipts: [good] });
    expect(again.json).toMatchObject({
      accepted: 0,
      rejected: [{ reason: 'Payment already has a receipt' }],
    });

    clock.now = E0_START + 2 * HOUR;
    const late = await call(api, 'POST', '/v1/receipts', undefined, {
      receipts: [await receipt(buyers[3], at, 200)],
    });
    expect(late.json).toMatchObject({
      accepted: 0,
      rejected: [{ reason: 'Epoch already closed' }],
    });
  });
});

describe('an outage, end to end', () => {
  it('turns probes and receipts into a settled, claimable payout', async () => {
    // Every region sees the endpoint down for the whole hour.
    for (const m of monitors) {
      const probes = [];
      for (let i = 0; i < 60; i++) {
        const p = {
          guaranteeId: '1',
          kind: 'health' as const,
          at: E0_START + i * 60_000,
          status: 0,
          ok: false,
          latencyMs: null,
          schemaOk: null,
        };
        probes.push({
          ...p,
          signature: await m.acct.signMessage({ message: probeMessage(m.region, p) }),
        });
      }
      const r = await monitorCall(m, 'POST', '/v1/monitor/probes', {
        monitor: m.acct.address,
        region: m.region,
        probes,
      });
      expect(r.json).toMatchObject({ ok: true, accepted: 60, rejected: [] });
    }
    // A forged report and an unsigned request are refused.
    const forged = await monitorCall(monitors[0], 'POST', '/v1/monitor/probes', {
      monitor: monitors[1].acct.address,
      region: 'eu-west',
      probes: [],
    });
    expect(forged.status).toBe(400);
    expect((await call(api, 'GET', '/v1/monitor/targets', undefined)).status).toBe(401);
    const targets = await monitorCall(monitors[0], 'GET', '/v1/monitor/targets');
    expect(targets.json.targets).toHaveLength(1);

    // Five buyers each paid $1 for a call in minute 55 that failed (and one in minute 5).
    const receipts = [];
    for (const b of buyers) receipts.push(await receipt(b, E0_START + 55 * 60_000 + 1000, 503));
    receipts.push(await receipt(buyers[0], E0_START + 5 * 60_000, 503));
    const up = await call(api, 'POST', '/v1/receipts', undefined, { receipts });
    expect(up.json.accepted).toBe(6);

    // The worker closes the epoch after its grace period.
    clock.now = E0_START + HOUR + 11 * 60_000;
    let tick = await runGuaranteeTick(db(), { chain: fake.chain, feesEnabled: false, now: now() });
    expect(tick.closed).toBeGreaterThanOrEqual(1);
    const result = await db().epochResult.findUniqueOrThrow({
      where: { guaranteeId_epoch: { guaranteeId, epoch: E0 } },
    });
    expect(result).toMatchObject({ downMinutes: 60, breached: true, state: 'COMPUTED' });
    expect(result.breaches).toContain('uptime');
    // 43 minutes allowed a month: minutes 43-59 pay back, so minute 55 does and minute 5 does not.
    // Each buyer: min(10 x $1, $1000 x 1/5, 20% of $1000) = $10.
    expect(result.totalPayoutMicros).toBe(50_000_000n);

    // Monitors check and sign the root; two of three is enough.
    for (const m of monitors.slice(0, 2)) {
      const { json } = await monitorCall(m, 'GET', '/v1/monitor/roots');
      const [root] = json.roots as {
        guaranteeId: string;
        epoch: number;
        root: Hex;
        total: string;
        coveredVolume: string;
      }[];
      if (!root) throw new Error('no root to sign');
      const inputs = await monitorCall(
        m,
        'GET',
        `/v1/monitor/epochs/${root.guaranteeId}/${String(root.epoch)}`,
      );
      expect((inputs.json.probes as unknown[]).length).toBe(180);
      const signature = await m.acct.signTypedData({
        domain: settlementDomain(84532, deployment.settlement),
        types: EPOCH_ROOT_TYPES,
        primaryType: 'EpochRoot',
        message: {
          guaranteeId: 1n,
          epoch: BigInt(root.epoch),
          root: root.root,
          total: BigInt(root.total),
          coveredVolume: BigInt(root.coveredVolume),
        },
      });
      const s = await monitorCall(
        m,
        'POST',
        `/v1/monitor/roots/${root.guaranteeId}/${String(root.epoch)}/signature`,
        { signature },
      );
      expect(s.json.ok).toBe(true);
    }

    tick = await runGuaranteeTick(db(), { chain: fake.chain, feesEnabled: false, now: now() });
    expect(tick.submitted).toBe(1);
    const submitted = fake.calls.find((c) => c.fn === 'submitRoot')?.args as { sigs: Hex[] };
    expect(submitted.sigs).toHaveLength(2);

    // Pending during the challenge window.
    const pending = await call(api, 'GET', `/v1/payouts/${buyers[1].address}`, undefined);
    expect(pending.json).toMatchObject({ claimableUsd: '0', pendingUsd: '10' });

    // The provider may dispute while the window is open.
    const dispute = await call(api, 'POST', '/v1/disputes', serverKey, {
      guaranteeId,
      epoch: E0,
      reason: 'Our load balancer logs show 200s all hour.',
      evidence: 'lb logs...',
    });
    expect(dispute.status).toBe(200);
    expect((dispute.json.transactions as unknown[]).length).toBe(2);

    // The window closes with no dispute on chain: the relayer finalizes.
    clock.now += 25 * HOUR;
    tick = await runGuaranteeTick(db(), { chain: fake.chain, feesEnabled: false, now: now() });
    expect(tick.finalized).toBe(1);
    const lateDispute = await call(api, 'POST', '/v1/disputes', serverKey, {
      guaranteeId,
      epoch: E0,
      reason: 'Our load balancer logs show 200s all hour.',
      evidence: 'lb logs...',
    });
    expect(lateDispute.status).toBe(409);

    const claimable = await call(api, 'GET', `/v1/payouts/${buyers[1].address}`, undefined);
    expect(claimable.json).toMatchObject({ claimableUsd: '10', pendingUsd: '0' });

    // The buyer can send the claim itself, or ask the relayer.
    const claim = await call(api, 'POST', `/v1/payouts/${buyers[1].address}/claim`, undefined, {
      relay: true,
    });
    expect(claim.json).toMatchObject({ totalUsd: '10', relayed: true });
    const [c0] = claim.json.claims as { proof: Hex[]; to: string }[];
    if (!c0) throw new Error('no claim');
    expect(c0.to).toBe(deployment.settlement);
    expect(
      verifyMerkleProof(
        payoutLeaf(1n, E0, buyers[1].address.toLowerCase(), 10_000_000n),
        c0.proof,
        result.merkleRoot as Hex,
      ),
    ).toBe(true);

    tick = await runGuaranteeTick(db(), { chain: fake.chain, feesEnabled: false, now: now() });
    expect(tick.relayed).toBe(1);
    const done = await call(api, 'GET', `/v1/payouts/${buyers[1].address}`, undefined);
    expect(done.json).toMatchObject({ claimableUsd: '0', claimedUsd: '10' });

    // The reliability page now shows the broken epoch.
    const rel = await call(api, 'GET', '/v1/guarantees/1/reliability?range=30d', undefined);
    expect(rel.json.summary).toMatchObject({ uptimePct: '0', breachedEpochs: 1, paidOutUsd: '50' });
  });
});
