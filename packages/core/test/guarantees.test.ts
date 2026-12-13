import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import {
  aggregateEpoch,
  allowedDownMinutes,
  buildPayoutTree,
  buyerReceiptMessage,
  BUYER_RECEIPT_TYPES,
  checkResponseFormat,
  computePayouts,
  epochMinutes,
  epochOf,
  monthlyProviderCost,
  parseGuaranteeTerms,
  payoutLeaf,
  percentile,
  providerReceiptMessage,
  PROVIDER_RECEIPT_TYPES,
  readManifestGuarantee,
  receiptDomain,
  receiptSchema,
  requestHash,
  scheduleTermsChange,
  sumPayouts,
  termsAt,
  validateMaintenance,
  verifyMerkleProof,
  verifyReceipt,
  type ProbeSample,
  type ReceiptSample,
} from '../src/index.js';

const USD = 1_000_000n;
const terms = parseGuaranteeTerms({
  uptimeTargetBps: 9990,
  p95LatencyMs: 800,
  maxErrorRateBps: 100,
  payoutMultiple: 10,
  epochCapUsd: '5000',
  minBondUsd: '10000',
});

describe('terms', () => {
  it('validates and defaults', () => {
    expect(terms.epochSeconds).toBe(3600);
    expect(terms.maxSchemaFailBps).toBe(100);
    expect(allowedDownMinutes(9990)).toBe(43);
    expect(() => parseGuaranteeTerms({ ...terms, minBondUsd: '100', epochCapUsd: '5000' })).toThrow(
      /minimum bond/,
    );
    expect(() => parseGuaranteeTerms({ ...terms, epochSeconds: 5000 })).toThrow();
  });

  it('applies changed terms from the next epoch only, with a fixed epoch length', () => {
    const next = parseGuaranteeTerms({ ...terms, uptimeTargetBps: 9900 });
    expect(scheduleTermsChange(terms, next, 100)).toEqual({ fromEpoch: 101 });
    expect(scheduleTermsChange(terms, { ...next, epochSeconds: 7200 }, 100)).toHaveProperty(
      'error',
    );
    const g = { terms, pendingTerms: next, pendingFromEpoch: 101 };
    expect(termsAt(g, 100).uptimeTargetBps).toBe(9990);
    expect(termsAt(g, 101).uptimeTargetBps).toBe(9900);
  });
});

describe('payouts', () => {
  it('pays the worked example: $300 spent in an outage, k = 10, $5,000 cap', () => {
    const spend = new Map([
      ['0xa', 100n * USD],
      ['0xb', 100n * USD],
      ['0xc', 100n * USD],
    ]);
    const p = computePayouts(spend, 10, 5000n * USD);
    expect(sumPayouts(p)).toBe(3000n * USD);
    expect(p.get('0xb')).toBe(1000n * USD);
    // One buyer spending more than $100 is held to 20% of the cap ($1,000).
    const big = computePayouts(
      new Map([
        ['0xa', 120n * USD],
        ['0xb', 180n * USD],
      ]),
      10,
      5000n * USD,
    );
    expect(sumPayouts(big)).toBe(2000n * USD);
  });

  it('shares the cap in proportion to spend and caps any buyer at 20%', () => {
    const spend = new Map([
      ['0xa', 900n * USD],
      ['0xb', 100n * USD],
    ]);
    const p = computePayouts(spend, 10, 5000n * USD);
    // k*spend would be $10,000; the cap share gives a $4,500 / b $500; a is held to 20%.
    expect(p.get('0xa')).toBe(1000n * USD);
    expect(p.get('0xb')).toBe(500n * USD);
    expect(sumPayouts(p) <= 5000n * USD).toBe(true);
  });
});

describe('merkle', () => {
  it('gives every buyer a proof against the root', () => {
    const payouts = new Map<string, bigint>();
    for (let i = 1; i <= 7; i++) payouts.set(`0x${String(i).repeat(40)}`, BigInt(i) * USD);
    const tree = buildPayoutTree(42n, 491_000, payouts);
    expect(tree.total).toBe(28n * USD);
    for (const e of tree.entries) {
      const leaf = payoutLeaf(42n, 491_000, e.buyer, e.amount);
      expect(verifyMerkleProof(leaf, e.proof, tree.root)).toBe(true);
      expect(
        verifyMerkleProof(payoutLeaf(42n, 491_000, e.buyer, e.amount + 1n), e.proof, tree.root),
      ).toBe(false);
    }
    const one = buildPayoutTree(1n, 1, new Map([[`0x${'1'.repeat(40)}`, 5n]]));
    expect(one.entries[0]?.proof).toEqual([]);
    expect(one.root).toBe(payoutLeaf(1n, 1, `0x${'1'.repeat(40)}`, 5n));
  });
});

describe('aggregation', () => {
  const epoch = epochOf(Date.UTC(2026, 11, 13, 10), 3600);
  const mins = epochMinutes(epoch, 3600);
  const regions = ['fra', 'iad', 'sin'];
  const probe = (region: string, at: number, ok: boolean, latencyMs = 200): ProbeSample => ({
    region,
    at,
    kind: 'health',
    ok,
    status: ok ? 200 : 0,
    latencyMs: ok ? latencyMs : null,
    schemaOk: null,
  });
  const healthy = mins.flatMap((m) => regions.map((r) => probe(r, m, true)));
  const base = {
    epoch,
    terms,
    activeRegions: 3,
    receipts: [] as ReceiptSample[],
    maintenance: [],
    priorMonthDownMinutes: 0,
  };

  it('counts a minute down only when two thirds of regions fail', () => {
    const probes = mins.flatMap((m, i) =>
      regions.map((r, j) => probe(r, m, !(i < 5 && j < 2) && !(i >= 5 && i < 8 && j === 0))),
    );
    const out = aggregateEpoch({ ...base, probes });
    expect(out.minutesObserved).toBe(60);
    expect(out.downMinutes).toBe(5);
    expect(out.breached).toBe(false);
    expect(out.p95LatencyMs).toBe(200);
  });

  it('pays back spend in the down minutes beyond the monthly allowance', () => {
    const probes = mins.flatMap((m, i) => regions.map((r) => probe(r, m, i >= 30)));
    const r = (buyer: string, at: number, usd: bigint): ReceiptSample => ({
      buyer,
      at,
      amountMicros: usd * USD,
      status: 503,
      schemaOk: false,
      providerSigned: true,
    });
    const receipts = [
      r('0xA', mins[0] ?? 0, 10n),
      r('0xa', mins[29] ?? 0, 5n),
      r('0xb', mins[40] ?? 0, 7n),
    ];
    const out = aggregateEpoch({ ...base, probes, receipts, priorMonthDownMinutes: 20 });
    // 30 minutes down; 23 left in the allowance, so the last 7 down minutes are breached.
    expect(out.downMinutes).toBe(30);
    expect(out.monthDownMinutes).toBe(50);
    expect(out.breaches).toEqual(['uptime']);
    expect(out.breachedMinutes).toHaveLength(7);
    expect(out.breachedSpend.get('0xa')).toBe(5n * USD);
    expect(out.breachedSpend.has('0xb')).toBe(false);
    expect(out.coveredMicros).toBe(22n * USD);
  });

  it('does not mark a clean epoch breached after the allowance is spent', () => {
    const probes = mins.flatMap((m) => regions.map((r) => probe(r, m, true)));
    const out = aggregateEpoch({ ...base, probes, priorMonthDownMinutes: 100 });
    expect(out.downMinutes).toBe(0);
    expect(out.breached).toBe(false);
  });

  it('ignores announced maintenance', () => {
    const probes = mins.flatMap((m) => regions.map((r) => probe(r, m, false)));
    const out = aggregateEpoch({
      ...base,
      probes,
      maintenance: [{ start: mins[0] ?? 0, end: (mins[59] ?? 0) + 60_000 }],
    });
    expect(out.minutesObserved).toBe(0);
    expect(out.downMinutes).toBe(0);
  });

  it('breaks the latency promise on the 95th percentile of minute medians', () => {
    const probes = mins.flatMap((m, i) =>
      regions.map((r) => probe(r, m, true, i < 55 ? 300 : 2000)),
    );
    const out = aggregateEpoch({ ...base, probes });
    expect(out.p95LatencyMs).toBe(2000);
    expect(out.breaches).toEqual(['latency']);
    expect(out.breachedMinutes).toHaveLength(60);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it('counts one-sided receipts only when monitors confirmed a problem', () => {
    const receipts: ReceiptSample[] = Array.from({ length: 30 }, (_, i) => ({
      buyer: '0xc',
      at: mins[i] ?? 0,
      amountMicros: USD,
      status: 500,
      schemaOk: false,
      providerSigned: false,
    }));
    const clean = aggregateEpoch({ ...base, probes: healthy, receipts });
    expect(clean.calls).toBe(0);
    expect(clean.breached).toBe(false);
    const oneRegionFails = healthy.map((p, i) => (i === 0 ? { ...p, ok: false, status: 0 } : p));
    const confirmed = aggregateEpoch({ ...base, probes: oneRegionFails, receipts });
    expect(confirmed.monitorConfirmed).toBe(true);
    expect(confirmed.breaches).toContain('errors');
    expect(confirmed.breachedSpend.get('0xc')).toBe(30n * USD);
    // Receipts add weight: one failing region plus failing traffic marks the minute down.
    expect(confirmed.downMinutes).toBe(1);
  });
});

describe('receipts', () => {
  const provider = privateKeyToAccount(`0x${'11'.repeat(32)}`);
  const buyer = privateKeyToAccount(`0x${'22'.repeat(32)}`);
  const domain = receiptDomain(84532, `0x${'ab'.repeat(20)}`);

  async function make(over: { providerSigned?: boolean } = {}) {
    const body = {
      guaranteeId: '7',
      requestHash: requestHash('GET', '/v1/forecast?city=paris'),
      paymentTx: `0x${'cd'.repeat(32)}`,
      amount: '10000',
      status: 200,
      schemaOk: true,
      servedAt: 1_765_000_000_500,
      serverMs: 120,
    };
    const providerSig = await provider.signTypedData({
      domain,
      types: PROVIDER_RECEIPT_TYPES,
      primaryType: 'ProviderReceipt',
      message: providerReceiptMessage(body),
    });
    const p = over.providerSigned === false ? null : { ...body, signature: providerSig };
    const r = {
      guaranteeId: body.guaranteeId,
      requestHash: body.requestHash,
      paymentTx: body.paymentTx,
      amount: body.amount,
      buyer: buyer.address,
      tStart: 1_765_000_000_000,
      tEnd: 1_765_000_000_700,
      status: 200,
      schemaOk: true,
    };
    const buyerSig = await buyer.signTypedData({
      domain,
      types: BUYER_RECEIPT_TYPES,
      primaryType: 'BuyerReceipt',
      message: buyerReceiptMessage(r, p?.signature ?? null),
    });
    return receiptSchema.parse({ ...r, provider: p, buyerSig });
  }

  it('verifies both signatures', async () => {
    const r = await make();
    expect(await verifyReceipt(r, { domain, providerSigner: provider.address })).toEqual({
      ok: true,
      providerSigned: true,
    });
    expect(await verifyReceipt(r, { domain, providerSigner: buyer.address })).toMatchObject({
      ok: false,
    });
    const oneSided = await make({ providerSigned: false });
    expect(await verifyReceipt(oneSided, { domain, providerSigner: provider.address })).toEqual({
      ok: true,
      providerSigned: false,
    });
  });

  it('rejects a receipt whose parts disagree or that was altered', async () => {
    const r = await make();
    const altered = { ...r, amount: '999999' };
    expect((await verifyReceipt(altered, { domain, providerSigner: provider.address })).ok).toBe(
      false,
    );
    expect(requestHash('get', '/x', 'a')).not.toBe(requestHash('GET', '/x', 'b'));
    expect(requestHash('get', '/x')).toBe(requestHash('GET', '/x', ''));
  });
});

describe('maintenance, format, fees and manifest', () => {
  const now = Date.UTC(2026, 11, 13);
  const h = 3_600_000;
  it('needs 24 hours notice and allows 4 hours per period', () => {
    expect(validateMaintenance([], { start: now + h, end: now + 2 * h }, now)).toMatch(/24 hours/);
    const w = { start: now + 25 * h, end: now + 28 * h };
    expect(validateMaintenance([], w, now)).toBeUndefined();
    expect(validateMaintenance([w], { start: now + 30 * h, end: now + 32 * h }, now)).toMatch(
      /4 hours/,
    );
  });

  it('checks the declared response format', () => {
    const schema = {
      type: 'object' as const,
      required: ['temp'],
      properties: { temp: { type: 'number' as const } },
    };
    expect(checkResponseFormat(schema, '{"temp":21.5}', 'application/json')).toBe(true);
    expect(checkResponseFormat(schema, '{"temp":"hot"}', 'application/json')).toBe(false);
    expect(checkResponseFormat(schema, '<html>error</html>', 'text/html')).toBe(false);
    expect(checkResponseFormat(null, '', 'application/json')).toBe(false);
  });

  it('prices the unit example at about $216 a month', () => {
    const c = monthlyProviderCost({
      volumeMicros: 20_000n * USD,
      bondMicros: 10_000n * USD,
      endpoints: 1,
    });
    expect(c.volumeFee).toBe(150n * USD);
    expect(c.monitoring).toBe(49n * USD);
    expect(Number(c.total) / 1e6).toBeCloseTo(215.44, 1);
  });

  it('reads the manifest guarantee block and ignores a broken one', () => {
    const g = {
      id: 'g1',
      network: 'eip155:8453',
      registry: `0x${'1'.repeat(40)}`,
      bondVault: `0x${'2'.repeat(40)}`,
      onchainId: '3',
      bondUsd: '10000',
      promises: {
        uptimePct: '99.9',
        p95LatencyMs: 800,
        maxErrorRatePct: '1',
        payoutMultiple: 10,
        epochCapUsd: '5000',
      },
      reliabilityUrl: 'https://privex.world/guarantees/g1',
      lookupUrl: 'https://api.privex.world/v1/guarantees/g1',
    };
    expect(readManifestGuarantee({ guarantee: g })?.id).toBe('g1');
    expect(readManifestGuarantee({ guarantee: { ...g, bondUsd: 'lots' } })).toBeNull();
    expect(readManifestGuarantee({})).toBeNull();
  });
});
