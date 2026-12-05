import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import type { EvmReader } from '../src/modules/marketplace/evm.js';
import type { ChainBlock, ChainReceipt, ChainTx } from '../src/modules/marketplace/fee.js';
import { remindDue } from '../src/modules/marketplace/fee-scheduler.js';
import {
  refundOnDelist,
  settlePending,
  type FeeDeps,
} from '../src/modules/marketplace/fee-service.js';
import { listingFeeConfig } from '../src/app.js';
import {
  bearer,
  buildTestApp,
  enrollVerifiedFactor,
  errorOf,
  resetDb,
  signToken,
  testEnv,
  type Notification,
} from './helpers.js';
import { seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

const FEE_ADDRESS = '0x00000000000000000000000000000000000fee01';
const OWNER_WALLET = '0x0000000000000000000000000000000000000b0b';
const USD_PER_ETH = 2_000_000_000n; // $2,000 → $5 is exactly 0.0025 ETH
const QUOTED_WEI = 2_500_000_000_000_000n;
const ENV = {
  LISTING_FEE_ADDRESS: FEE_ADDRESS,
  LISTING_FEE_MIN_AGE_SECONDS: '1200',
  ROBINHOOD_CHAIN_ID: '4663',
};

/** An in-memory Robinhood Chain: transactions we "mine" at a chosen time. */
function fakeChain() {
  const txs = new Map<string, { tx: ChainTx; receipt: ChainReceipt; block: ChainBlock }>();
  let n = 0;
  const reader: EvmReader = {
    chainId: () => Promise.resolve(4663),
    transaction: (h) => Promise.resolve(txs.get(h)?.tx ?? null),
    receipt: (h) => Promise.resolve(txs.get(h)?.receipt ?? null),
    blockByHash: (bh) =>
      Promise.resolve([...txs.values()].find((t) => t.block.hash === bh)?.block ?? null),
  };
  function mine(o: { from?: string; to: string; wei: bigint; at: Date; status?: '0x1' | '0x0' }) {
    n++;
    const hash = `0x${n.toString(16).padStart(64, 'a')}`;
    const blockHash = `0x${n.toString(16).padStart(64, 'b')}`;
    const number = `0x${(1000 + n).toString(16)}`;
    txs.set(hash, {
      tx: {
        hash,
        from: o.from ?? OWNER_WALLET,
        to: o.to,
        value: `0x${o.wei.toString(16)}`,
        chainId: '0x1237',
        blockHash,
        blockNumber: number,
      },
      receipt: { status: o.status ?? '0x1', blockHash, blockNumber: number },
      block: {
        hash: blockHash,
        number,
        timestamp: `0x${Math.floor(o.at.getTime() / 1000).toString(16)}`,
      },
    });
    return hash;
  }
  return { reader, mine };
}

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let notifications: Notification[];
let upstream: MockUpstream;
const chain = fakeChain();
let jwt: string;
let admin: string;
let feeDeps: FeeDeps;

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog, notifications } = await buildTestApp({
    envOverrides: ENV,
    listingFee: { evm: chain.reader, price: () => Promise.resolve(USD_PER_ETH) },
  }));
  feeDeps = {
    db,
    evm: chain.reader,
    price: () => Promise.resolve(USD_PER_ETH),
    config: listingFeeConfig(testEnv(ENV)),
  };
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  notifications.length = 0;
  await seedTestCatalog(db, upstream.url);
  const userId = randomUUID();
  jwt = await signToken({ sub: userId, email: 'ada@miner.test', aal: 'aal2' });
  const adminId = randomUUID();
  await db.user.create({ data: { id: adminId, email: 'admin@nacre.test', role: 'admin' } });
  await enrollVerifiedFactor(db, adminId);
  admin = await signToken({ sub: adminId, email: 'admin@nacre.test', aal: 'aal2' });
});
afterAll(async () => {
  await app.close();
  await upstream.close();
});

const call = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
  token = jwt,
) => app.inject({ method, url, headers: bearer(token), ...(payload ? { payload } : {}) });

/** A registered miner with an onboarded endpoint for test/echo, listed at list price. */
async function listedEndpoint() {
  expect((await call('POST', '/api/miner', { displayName: 'Ada GPUs' })).statusCode).toBe(201);
  const miner = await db.miner.findFirstOrThrow();
  const echo = await db.model.findUniqueOrThrow({ where: { slug: 'test/echo' } });
  const provider = await db.provider.create({
    data: {
      slug: `miner-${randomUUID().slice(0, 8)}`,
      name: 'miner endpoint',
      adapter: 'openai_compat',
      kind: 'miner',
      minerId: miner.id,
      baseUrl: 'http://127.0.0.1:9/v1',
      onboardedAt: new Date(),
      routes: {
        create: {
          modelId: echo.id,
          upstreamModelName: 'echo',
          costInMicrosPer1M: 0n,
          costOutMicrosPer1M: 0n,
        },
      },
    },
  });
  const listed = await call('PUT', `/api/miner/endpoints/${provider.id}/listing`, {
    priceIn: '1',
    priceOut: '2',
  });
  expect(listed.statusCode).toBe(200);
  return provider.id;
}

async function routable(providerId: string) {
  catalog.invalidate();
  return (await catalog.get()).router.providers.some((p) => p.id === providerId);
}

async function quote(endpointId: string) {
  const res = await call('POST', `/api/miner/endpoints/${endpointId}/listing/fee-quote`);
  expect(res.statusCode).toBe(200);
  return res.json<{
    quote: { id: string; wei: string; eth: string; payTo: string; chainId: number };
  }>().quote;
}

describe('listing fee (M19)', () => {
  it('keeps unpaid listings off the network, and quotes $5 in ETH at the day’s rate', async () => {
    const ep = await listedEndpoint();
    expect(await routable(ep)).toBe(false);
    const state = await call('GET', `/api/miner/endpoints/${ep}/listing/fee`);
    expect(state.json<{ data: unknown }>().data).toMatchObject({
      enabled: true,
      feeUsd: '5',
      periodDays: 30,
      chainId: 4663,
      payTo: FEE_ADDRESS,
      paidThrough: null,
    });
    const q = await quote(ep);
    expect(q).toMatchObject({
      wei: QUOTED_WEI.toString(),
      eth: '0.0025',
      payTo: FEE_ADDRESS,
      chainId: 4663,
    });
    const pub = await app.inject({ method: 'GET', url: '/api/marketplace' });
    expect(pub.json<{ data: unknown[] }>().data).toHaveLength(0);
  });

  it('settles a payment after it is old enough, then the listing routes for 30 days', async () => {
    const ep = await listedEndpoint();
    const q = await quote(ep);
    const hash = chain.mine({
      to: FEE_ADDRESS,
      wei: QUOTED_WEI,
      at: new Date(Date.now() - 20_000),
    });
    const res = await call('POST', `/api/miner/listing-fee-quotes/${q.id}/payment`, {
      txHash: hash,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ payment: { status: string } }>().payment.status).toBe('pending');
    expect(await routable(ep)).toBe(false);

    // The scheduler settles it once it is past Ethereum finality.
    const later = new Date(Date.now() + 25 * 60_000);
    expect(await settlePending(feeDeps, later)).toBe(1);
    const listing = await db.listing.findFirstOrThrow();
    expect(listing.paidThrough?.getTime()).toBe(later.getTime() + 30 * 86_400_000);
    expect(await routable(ep)).toBe(true);
    // Settling again changes nothing.
    expect(await settlePending(feeDeps, later)).toBe(0);

    // The same transaction can't pay another quote.
    const q2 = await quote(ep);
    const reused = await call('POST', `/api/miner/listing-fee-quotes/${q2.id}/payment`, {
      txHash: hash,
    });
    expect(reused.statusCode).toBe(409);
    expect(errorOf(reused).code).toBe('tx_already_used');
  });

  it('rejects wrong payments for good and needs a new quote', async () => {
    const ep = await listedEndpoint();
    const old = new Date(Date.now() - 30 * 60_000);
    for (const [wei, to, reason] of [
      [QUOTED_WEI - 1n, FEE_ADDRESS, /less than/],
      [QUOTED_WEI, OWNER_WALLET, /listing-fee address/],
    ] as const) {
      const q = await quote(ep);
      const hash = chain.mine({ to, wei, at: new Date(Date.now() - 1_000) });
      const res = await call('POST', `/api/miner/listing-fee-quotes/${q.id}/payment`, {
        txHash: hash,
      });
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).message).toMatch(reason);
      const again = await call('POST', `/api/miner/listing-fee-quotes/${q.id}/payment`, {
        txHash: chain.mine({ to: FEE_ADDRESS, wei: QUOTED_WEI, at: new Date() }),
      });
      expect(errorOf(again).code).toBe('quote_already_paid');
    }
    // Mined before the quote was made: refused (it could be someone else's old payment).
    const q = await quote(ep);
    const early = chain.mine({ to: FEE_ADDRESS, wei: QUOTED_WEI, at: old });
    const res = await call('POST', `/api/miner/listing-fee-quotes/${q.id}/payment`, {
      txHash: early,
    });
    expect(errorOf(res).message).toMatch(/older than the quote/);
    // Unknown hash: not stored, so the owner can retry once it is mined.
    const q3 = await quote(ep);
    const missing = await call('POST', `/api/miner/listing-fee-quotes/${q3.id}/payment`, {
      txHash: `0x${'c'.repeat(64)}`,
    });
    expect(errorOf(missing).code).toBe('tx_not_found');
    expect(await db.listingFeePayment.count({ where: { quoteId: q3.id } })).toBe(0);
    expect(await db.listing.findFirstOrThrow().then((l) => l.paidThrough)).toBeNull();
  });

  it('refunds pro rata on delisting; an admin sends and verifies it', async () => {
    const ep = await listedEndpoint();
    const q = await quote(ep);
    const hash = chain.mine({
      to: FEE_ADDRESS,
      wei: QUOTED_WEI,
      at: new Date(Date.now() - 30 * 60_000 + 5_000),
    });
    // The quote was made just now, so back-date it to cover the block.
    await db.listingFeeQuote.update({
      where: { id: q.id },
      data: { createdAt: new Date(Date.now() - 31 * 60_000) },
    });
    const paid = await call('POST', `/api/miner/listing-fee-quotes/${q.id}/payment`, {
      txHash: hash,
    });
    expect(paid.json<{ payment: { status: string } }>().payment.status).toBe('confirmed');
    const payment = await db.listingFeePayment.findFirstOrThrow();
    const start = payment.periodStart ?? new Date();

    // Ten of thirty days in: two thirds back to the paying address.
    const listing = await db.listing.findFirstOrThrow();
    await db.listing.update({ where: { id: listing.id }, data: { status: 'delisted' } });
    await db.$transaction((tx) =>
      refundOnDelist(tx, listing.id, new Date(start.getTime() + 10 * 86_400_000)),
    );
    const refund = await db.listingFeeRefund.findFirstOrThrow();
    expect(refund).toMatchObject({ reason: 'delisted', status: 'due', toAddress: OWNER_WALLET });
    expect(BigInt(refund.weiAmount.toFixed(0))).toBe((QUOTED_WEI * 2n) / 3n);

    const queue = await call('GET', '/api/admin/listing-fee/refunds', undefined, admin);
    expect(queue.json<{ data: Array<{ id: string; eth: string }> }>().data).toEqual([
      expect.objectContaining({ id: refund.id, toAddress: OWNER_WALLET }),
    ]);
    expect((await call('GET', '/api/admin/listing-fee/refunds')).statusCode).toBe(403);

    const short = chain.mine({ from: FEE_ADDRESS, to: OWNER_WALLET, wei: 1n, at: new Date() });
    const bad = await call(
      'POST',
      `/api/admin/listing-fee/refunds/${refund.id}/sent`,
      { txHash: short },
      admin,
    );
    expect(bad.statusCode).toBe(400);
    const sent = chain.mine({
      from: FEE_ADDRESS,
      to: OWNER_WALLET,
      wei: BigInt(refund.weiAmount.toFixed(0)),
      at: new Date(),
    });
    const ok = await call(
      'POST',
      `/api/admin/listing-fee/refunds/${refund.id}/sent`,
      { txHash: sent },
      admin,
    );
    expect(ok.statusCode).toBe(200);
    expect((await db.listingFeeRefund.findFirstOrThrow()).status).toBe('sent');
    const again = await call(
      'POST',
      `/api/admin/listing-fee/refunds/${refund.id}/sent`,
      { txHash: sent },
      admin,
    );
    expect(errorOf(again).code).toBe('refund_already_sent');
  });

  it('refunds in full when the listing cannot go live by the time it settles', async () => {
    const ep = await listedEndpoint();
    const q = await quote(ep);
    const hash = chain.mine({
      to: FEE_ADDRESS,
      wei: QUOTED_WEI,
      at: new Date(Date.now() - 20_000),
    });
    await call('POST', `/api/miner/listing-fee-quotes/${q.id}/payment`, { txHash: hash });
    await db.provider.update({ where: { id: ep }, data: { status: 'suspended' } });
    await settlePending(feeDeps, new Date(Date.now() + 25 * 60_000));
    const refund = await db.listingFeeRefund.findFirstOrThrow();
    expect(refund).toMatchObject({ reason: 'never_live', toAddress: OWNER_WALLET });
    expect(BigInt(refund.weiAmount.toFixed(0))).toBe(QUOTED_WEI);
    expect((await db.listing.findFirstOrThrow()).paidThrough).toBeNull();
  });

  it('reminds the owner once, three days before the paid time ends', async () => {
    await listedEndpoint();
    const soon = new Date(Date.now() + 2 * 86_400_000);
    await db.listing.updateMany({ data: { paidThrough: soon } });
    const deps = { db, redis, notifier: app.notifier };
    expect(await remindDue(deps)).toBe(1);
    expect(await remindDue(deps)).toBe(0);
    expect(notifications.filter((n) => n.kind === 'listing_fee_due')).toEqual([
      expect.objectContaining({
        email: 'ada@miner.test',
        modelSlug: 'test/echo',
        paidThrough: soon,
      }),
    ]);
  });
});
