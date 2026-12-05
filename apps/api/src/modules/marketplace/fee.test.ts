import { describe, expect, it } from 'vitest';
import { createEthPrice, createEvmReader } from './evm.js';
import {
  checkPayment,
  formatEth,
  isAddress,
  isTxHash,
  nextPeriod,
  proRataRefundWei,
  usdStringToMicros,
  weiForUsd,
  type ChainBlock,
  type ChainReceipt,
  type ChainTx,
  type PaymentExpectation,
} from './fee.js';

const PAY_TO = '0x00000000000000000000000000000000000000aa';
const FROM = '0x00000000000000000000000000000000000000bb';
const HASH = `0x${'1'.repeat(64)}`;
const BLOCK = `0x${'2'.repeat(64)}`;
const hex = (n: bigint | number) => `0x${n.toString(16)}`;

describe('fee arithmetic', () => {
  it('converts USD to wei, rounding up so the payment always covers the fee', () => {
    // $5 at $2,000/ETH is exactly 0.0025 ETH.
    expect(weiForUsd(5_000_000n, 2_000_000_000n)).toBe(2_500_000_000_000_000n);
    // $5 at $1,578.935/ETH: 5 / 1578.935 ETH, rounded up to the wei.
    const wei = weiForUsd(5_000_000n, 1_578_935_000n);
    expect(wei * 1_578_935_000n).toBeGreaterThanOrEqual(5_000_000n * 10n ** 18n);
    expect((wei - 1n) * 1_578_935_000n).toBeLessThan(5_000_000n * 10n ** 18n);
    expect(() => weiForUsd(0n, 1n)).toThrow(RangeError);
  });

  it('formats wei as exact ETH', () => {
    expect(formatEth(2_500_000_000_000_000n)).toBe('0.0025');
    expect(formatEth(10n ** 18n)).toBe('1');
    expect(formatEth(1n)).toBe('0.000000000000000001');
    expect(formatEth(-5n * 10n ** 17n)).toBe('-0.5');
  });

  it('parses exchange price strings into micro-dollars', () => {
    expect(usdStringToMicros('1578.935')).toBe(1_578_935_000n);
    expect(usdStringToMicros('1584.24000')).toBe(1_584_240_000n);
    expect(usdStringToMicros('3000.1234567')).toBe(3_000_123_456n); // truncated
    expect(usdStringToMicros('0')).toBeNull();
    expect(usdStringToMicros('-1')).toBeNull();
    expect(usdStringToMicros('abc')).toBeNull();
  });

  it('validates addresses and hashes', () => {
    expect(isAddress(PAY_TO)).toBe(true);
    expect(isAddress('0x123')).toBe(false);
    expect(isTxHash(HASH)).toBe(true);
    expect(isTxHash(PAY_TO)).toBe(false);
  });

  it('starts a new period when the paid time runs out, or now', () => {
    const now = new Date('2026-12-04T00:00:00Z');
    const later = new Date('2026-12-10T00:00:00Z');
    expect(nextPeriod(null, now, 30)).toEqual({
      start: now,
      end: new Date('2027-01-03T00:00:00Z'),
    });
    expect(nextPeriod(later, now, 30).start).toEqual(later);
    expect(nextPeriod(new Date('2026-12-01T00:00:00Z'), now, 30).start).toEqual(now);
  });

  it('refunds the unused share of a period, pro rata, rounded down', () => {
    const period = {
      start: new Date('2026-12-01T00:00:00Z'),
      end: new Date('2026-12-31T00:00:00Z'),
    };
    const paid = 3_000_000_000_000_000n;
    // 10 of 30 days used → two thirds back.
    expect(proRataRefundWei(paid, period, new Date('2026-12-11T00:00:00Z'))).toBe(
      2_000_000_000_000_000n,
    );
    expect(proRataRefundWei(paid, period, new Date('2026-11-01T00:00:00Z'))).toBe(paid);
    expect(proRataRefundWei(paid, period, new Date('2027-01-01T00:00:00Z'))).toBe(0n);
    expect(proRataRefundWei(7n, period, new Date('2026-12-11T00:00:00Z'))).toBe(4n);
    expect(proRataRefundWei(paid, { start: period.end, end: period.end }, period.end)).toBe(0n);
  });
});

describe('checkPayment', () => {
  const quotedAt = new Date('2026-12-04T10:00:00Z');
  const minedAt = new Date('2026-12-04T10:05:00Z');
  const expect_ = (over: Partial<PaymentExpectation> = {}): PaymentExpectation => ({
    payTo: PAY_TO,
    minWei: 1_000n,
    chainId: 4663,
    notBefore: quotedAt,
    notAfter: new Date('2026-12-04T10:30:00Z'),
    minAgeSeconds: 1_200,
    now: new Date('2026-12-04T10:30:00Z'),
    ...over,
  });
  const tx = (over: Partial<ChainTx> = {}): ChainTx => ({
    hash: HASH,
    from: FROM.toUpperCase().replace('0X', '0x'),
    to: PAY_TO.toUpperCase().replace('0X', '0x'),
    value: hex(1_000n),
    chainId: hex(4663),
    blockHash: BLOCK,
    blockNumber: hex(100),
    ...over,
  });
  const receipt = (over: Partial<ChainReceipt> = {}): ChainReceipt => ({
    status: '0x1',
    blockHash: BLOCK,
    blockNumber: hex(100),
    ...over,
  });
  const block = (at = minedAt): ChainBlock => ({
    hash: BLOCK,
    number: hex(100),
    timestamp: hex(Math.floor(at.getTime() / 1000)),
  });

  it('settles a correct payment once it is old enough, pending before', () => {
    const r = checkPayment(tx(), receipt(), block(), expect_());
    expect(r).toEqual({
      kind: 'settled',
      from: FROM,
      valueWei: 1_000n,
      blockNumber: 100n,
      blockTime: minedAt,
    });
    const young = checkPayment(
      tx(),
      receipt(),
      block(),
      expect_({ now: new Date('2026-12-04T10:10:00Z') }),
    );
    expect(young.kind).toBe('pending');
    // Overpaying is fine; the actual value is recorded.
    const over = checkPayment(tx({ value: hex(5_000n) }), receipt(), block(), expect_());
    expect(over).toMatchObject({ kind: 'settled', valueWei: 5_000n });
  });

  it('is not found while missing, unmined, or reorged away', () => {
    expect(checkPayment(null, null, null, expect_()).kind).toBe('not_found');
    expect(checkPayment(tx({ blockHash: null }), null, null, expect_()).kind).toBe('not_found');
    expect(
      checkPayment(tx(), receipt({ blockHash: `0x${'3'.repeat(64)}` }), block(), expect_()).kind,
    ).toBe('not_found');
  });

  it.each([
    ['another chain', tx({ chainId: hex(1) }), receipt(), block(), /different chain/],
    ['another recipient', tx({ to: FROM }), receipt(), block(), /listing-fee address/],
    ['contract creation', tx({ to: null }), receipt(), block(), /listing-fee address/],
    ['too little', tx({ value: hex(999n) }), receipt(), block(), /less than/],
    ['a failed transaction', tx(), receipt({ status: '0x0' }), block(), /failed/],
    ['an older transaction', tx(), receipt(), block(new Date('2026-12-04T09:00:00Z')), /older/],
    ['a late transaction', tx(), receipt(), block(new Date('2026-12-04T11:00:00Z')), /expired/],
  ])('rejects %s', (_name, t, r, b, reason) => {
    const out = checkPayment(t, r, b, expect_());
    expect(out.kind).toBe('rejected');
    if (out.kind === 'rejected') expect(out.reason).toMatch(reason);
  });

  it('accepts legacy transactions without a chain id', () => {
    expect(checkPayment(tx({ chainId: null }), receipt(), block(), expect_()).kind).toBe('settled');
  });
});

describe('createEvmReader', () => {
  it('sends JSON-RPC, retries failures, and never puts the URL in errors', async () => {
    const url = 'https://robinhood-mainnet.g.alchemy.com/v2/SECRETKEY';
    const bodies: unknown[] = [];
    let calls = 0;
    const fetchFn = ((_u: string, init: RequestInit) => {
      calls++;
      bodies.push(JSON.parse(init.body as string));
      if (calls === 1) return Promise.resolve(new Response('busy', { status: 503 }));
      return Promise.resolve(Response.json({ jsonrpc: '2.0', id: 1, result: '0x1237' }));
    }) as unknown as typeof fetch;
    const evm = createEvmReader({ url, fetch: fetchFn, sleep: () => Promise.resolve() });
    expect(await evm.chainId()).toBe(4663);
    expect(bodies[1]).toMatchObject({ jsonrpc: '2.0', method: 'eth_chainId', params: [] });

    const failing = createEvmReader({
      url,
      attempts: 2,
      fetch: () => Promise.resolve(Response.json({ error: { code: -32000, message: url } })),
      sleep: () => Promise.resolve(),
    });
    const message = await failing.transaction(HASH).then(
      () => '',
      (e: unknown) => (e instanceof Error ? e.message : ''),
    );
    expect(message).toMatch(/eth_getTransactionByHash: RPC error -32000/);
    expect(message).not.toContain('SECRETKEY');
  });
});

describe('createEthPrice', () => {
  const respond = (map: Record<string, unknown>) =>
    ((u: string) => {
      const body = Object.entries(map).find(([k]) => u.includes(k))?.[1];
      return body === undefined
        ? Promise.resolve(new Response('no', { status: 500 }))
        : Promise.resolve(Response.json(body));
    }) as unknown as typeof fetch;

  it('reads Coinbase, falling back to Kraken', async () => {
    const coinbase = createEthPrice(
      {
        fetch: respond({
          coinbase: { data: { amount: '1578.935', base: 'ETH', currency: 'USD' } },
        }),
      },
      usdStringToMicros,
    );
    expect(await coinbase()).toBe(1_578_935_000n);
    const kraken = createEthPrice(
      {
        fetch: respond({
          kraken: { error: [], result: { XETHZUSD: { c: ['1584.24000', '3.2'] } } },
        }),
      },
      usdStringToMicros,
    );
    expect(await kraken()).toBe(1_584_240_000n);
    const none = createEthPrice({ fetch: respond({}) }, usdStringToMicros);
    await expect(none()).rejects.toThrow(/No ETH\/USD price/);
  });
});
