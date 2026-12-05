import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  openJournal,
  runOnce,
  type ApiClient,
  type ApiUtxo,
  type SignerDeps,
} from '@nacre/payout-signer';
import type { SignerReport } from '@nacre/shared';
import { CHANGE, planTransaction, RECEIVE, WalletAccount } from '@nacre/wallet-core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { appendLedger } from '../src/billing/ledger.js';
import { createPearlRpc, type PearlRpc } from '../src/chain/rpc.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import { createPayoutScheduler } from '../src/modules/payouts/scheduler.js';
import { unpaidBalances } from '../src/modules/payouts/service.js';
import {
  bearer,
  buildTestApp,
  enrollVerifiedFactor,
  errorOf,
  resetDb,
  signToken,
} from './helpers.js';
import { startFakePearld, type FakePearld } from './fake-pearld.js';

// Public BIP-39 test vector: regtest test funds only.
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const hot = WalletAccount.fromMnemonic(MNEMONIC, 'regtest', 0);
const minerWallet = WalletAccount.fromMnemonic(MNEMONIC, 'regtest', 1);
const HOT_RECEIVE = hot.address(RECEIVE, 0);
const HOT_CHANGE = hot.address(CHANGE, 0);
const addr = (i: number) => minerWallet.address(RECEIVE, i).address;

const SIGNER_TOKEN = randomBytes(32).toString('base64url');
const BATCH_SEED = randomBytes(32);
const BATCH_PUBLIC = ed25519.getPublicKey(new Uint8Array(BATCH_SEED));
// A past Monday, so batches an admin prepares now see the same address holds as the schedule.
const MONDAY = new Date('2026-11-30T09:00:00Z');
const DAY = 86_400_000;

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let node: FakePearld;
let rpc: PearlRpc;
let admin: string;

beforeAll(async () => {
  node = await startFakePearld();
  rpc = createPearlRpc({ url: node.url, user: 'u', pass: 'p', retries: 0 });
  ({ app, db, redis } = await buildTestApp({
    chainRpc: rpc,
    envOverrides: {
      PEARL_NETWORK: 'regtest',
      PAYOUT_SIGNER_TOKEN: SIGNER_TOKEN,
      PAYOUT_BATCH_SIGNING_KEY: BATCH_SEED.toString('base64'),
      PAYOUT_HOT_WALLET_ADDRESSES: `${HOT_RECEIVE.address},${HOT_CHANGE.address}`,
      WALLET_RATE_LIMIT_RPM: '100000',
    },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  node.reject = null;
  node.unreachable.clear();
  node.broadcasts.length = 0;
  const adminId = randomUUID();
  await db.user.create({ data: { id: adminId, email: 'admin@nacre.test', role: 'admin' } });
  await enrollVerifiedFactor(db, adminId);
  admin = await signToken({ sub: adminId, email: 'admin@nacre.test', aal: 'aal2' });
});
afterAll(async () => {
  await app.close();
  await node.close();
});

/** A miner owed `owedMicros`, whose payout address was set `addressAgeH` hours before MONDAY. */
async function miner(
  i: number,
  owedMicros: bigint,
  opts: { addressAgeH?: number; status?: 'active' | 'suspended'; address?: string | null } = {},
) {
  const userId = randomUUID();
  await db.user.create({ data: { id: userId, email: `miner${String(i)}@nacre.test` } });
  const address = opts.address === undefined ? addr(i) : opts.address;
  const m = await db.miner.create({
    data: {
      userId,
      displayName: `Miner ${String(i)}`,
      payoutAddress: address,
      payoutAddressChangedAt: address
        ? new Date(MONDAY.getTime() - (opts.addressAgeH ?? 72) * 3_600_000)
        : null,
      status: opts.status ?? 'active',
    },
  });
  if (owedMicros > 0n) {
    await appendLedger(db, {
      idempotencyKey: `miner_earning:seed-${m.id}`,
      minerId: m.id,
      type: 'miner_earning',
      amountMicros: owedMicros,
    });
  }
  return { ...m, token: await signToken({ sub: userId, aal: 'aal2' }) };
}

/** Coins in the hot wallet, as the chain indexer would have stored them. */
async function fundHotWallet(grains: bigint[], tip = 200) {
  for (let h = 0; h <= tip; h++) {
    await db.chainBlock.create({
      data: {
        height: h,
        hash: h.toString(16).padStart(64, '0'),
        prevHash: (h - 1).toString(16).padStart(64, '0'),
        time: new Date(),
        txCount: 1,
      },
    });
  }
  for (const [n, g] of grains.entries()) {
    await db.chainTxOut.create({
      data: {
        txid: `f${String(n)}`.padEnd(64, 'f'),
        vout: 0,
        address: HOT_RECEIVE.address,
        valueGrains: g,
        scriptHex: HOT_RECEIVE.scriptHex,
        height: 10,
      },
    });
  }
}

const scheduler = () =>
  createPayoutScheduler({
    db,
    redis,
    rpc,
    minMicros: 10_000_000n,
    holdHours: 48,
    confirmations: 6,
  });

const adminCall = (method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({
    method,
    url,
    headers: bearer(admin),
    ...(payload ? { payload } : {}),
  });

/** The real payout signer, talking to this app through `inject` instead of HTTPS. */
function signerDeps(over: Partial<SignerDeps> = {}): SignerDeps {
  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({
      method,
      url,
      headers: url.startsWith('/internal/') ? bearer(SIGNER_TOKEN) : {},
      ...(payload ? { payload } : {}),
    });
    if (res.statusCode >= 400) throw new Error(`${url}: ${String(res.statusCode)} ${res.body}`);
    return res;
  };
  const api: ApiClient = {
    async nextBatch() {
      const res = await call('GET', '/internal/payouts/next');
      return res.statusCode === 204
        ? null
        : res.json<{ data: { batchId: string; payload: string; signature: string } }>().data;
    },
    async report(batchId: string, report: SignerReport) {
      const res = await call('POST', `/internal/payouts/batches/${batchId}/report`, report);
      return res.json<{ data: { status: string; txid: string | null } }>().data;
    },
    async utxos(addresses: string[]) {
      return (await call('POST', '/wallet/utxos', { addresses })).json<{ utxos: ApiUtxo[] }>()
        .utxos;
    },
    async feeRate() {
      return BigInt((await call('GET', '/wallet/fee-estimate')).json<{ normal: string }>().normal);
    },
  };
  return {
    api,
    account: hot,
    network: 'regtest',
    publicKey: BATCH_PUBLIC,
    caps: {
      maxPayoutGrains: 1_000n * 100_000_000n,
      maxBatchGrains: 10_000n * 100_000_000n,
      maxDailyGrains: 10_000n * 100_000_000n,
    },
    maxFeeRate: 50n,
    journal: openJournal(mkdtempSync(join(tmpdir(), 'signer-'))),
    ...over,
  };
}

async function batchOf(id: string) {
  return db.payoutBatch.findUniqueOrThrow({ where: { id }, include: { payouts: true } });
}

async function preparedAndApproved(usdPerPrl = '0.25') {
  await scheduler().round(MONDAY);
  const batch = await db.payoutBatch.findFirstOrThrow();
  const res = await adminCall('POST', `/api/admin/payouts/${batch.id}/approve`, { usdPerPrl });
  expect(res.statusCode).toBe(200);
  return batch.id;
}

describe('weekly batches', () => {
  it('include only active miners owed enough whose payout address is past the hold', async () => {
    const due = await miner(1, 25_000_000n);
    await miner(2, 5_000_000n); // below $10
    await miner(3, 30_000_000n, { addressAgeH: 1 }); // address changed an hour ago
    await miner(4, 50_000_000n, { status: 'suspended' });
    await miner(5, 50_000_000n, { address: null });

    await scheduler().round(new Date(MONDAY.getTime() + 60_000));
    const batches = await db.payoutBatch.findMany({ include: { payouts: true } });
    expect(batches).toHaveLength(1);
    expect(batches[0]?.status).toBe('draft');
    expect(batches[0]?.payouts).toEqual([
      expect.objectContaining({
        minerId: due.id,
        amountMicros: 25_000_000n,
        address: addr(1),
        firstPayout: true,
        status: 'pending',
      }),
    ]);
    // Nothing moved yet.
    expect((await unpaidBalances(db, [due.id])).get(due.id)).toBe(25_000_000n);

    // Later in the same week: no second batch, even after the draft is cancelled.
    await adminCall('POST', `/api/admin/payouts/${batches[0]?.id ?? ''}/cancel`);
    await redis.flushdb();
    await scheduler().round(new Date(MONDAY.getTime() + 2 * DAY));
    expect(await db.payoutBatch.count()).toBe(1);
    // Next Monday: a new one.
    await redis.flushdb();
    await scheduler().round(new Date(MONDAY.getTime() + 7 * DAY));
    expect(await db.payoutBatch.count()).toBe(2);

    const prepared = await db.auditLog.findFirstOrThrow({
      where: { action: 'payout.batch_prepared' },
    });
    expect(prepared.meta).toMatchObject({ by: 'schedule', payouts: 1 });
  });

  it('allow one open batch at a time, prepared by an admin too', async () => {
    await miner(1, 25_000_000n);
    const first = await adminCall('POST', '/api/admin/payouts');
    expect(first.json<{ data: { created: boolean } }>().data.created).toBe(true);
    const second = await adminCall('POST', '/api/admin/payouts');
    expect(second.statusCode).toBe(409);
    expect(errorOf(second).code).toBe('open_batch');
    const batch = await db.payoutBatch.findFirstOrThrow();
    expect(batch.createdById).not.toBeNull();

    await adminCall('POST', `/api/admin/payouts/${batch.id}/cancel`);
    expect((await batchOf(batch.id)).payouts[0]?.status).toBe('cancelled');
    const nothing = await db.miner.updateMany({ data: { payoutAddressChangedAt: new Date() } });
    expect(nothing.count).toBe(1);
    const none = await adminCall('POST', '/api/admin/payouts');
    expect(none.json<{ data: { reason: string } }>().data.reason).toBe('nothing_due');
  });
});

describe('approval', () => {
  it('converts at the admin’s rate, debits each miner once, and excludes what changed', async () => {
    const a = await miner(1, 25_000_000n);
    const b = await miner(2, 12_345_678n);
    const c = await miner(3, 40_000_000n);
    const d = await miner(4, 20_000_000n);
    await scheduler().round(MONDAY);
    const batch = await batchOf((await db.payoutBatch.findFirstOrThrow()).id);
    const payoutOf = (id: string) => batch.payouts.find((p) => p.minerId === id)?.id ?? '';
    // After the draft: c is suspended, d changes address.
    await db.miner.update({ where: { id: c.id }, data: { status: 'suspended' } });
    await app.inject({
      method: 'PATCH',
      url: '/api/miner',
      headers: bearer(d.token),
      payload: { payoutAddress: addr(9) },
    });

    const bad = await adminCall('POST', `/api/admin/payouts/${batch.id}/approve`, {
      usdPerPrl: '-1',
    });
    expect(errorOf(bad).code).toBe('invalid_rate');

    const res = await adminCall('POST', `/api/admin/payouts/${batch.id}/approve`, {
      usdPerPrl: '0.3',
      exclude: [payoutOf(b.id)],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: { excluded: { payoutId: string; reason: string }[] } }>();
    expect(body.data.excluded).toEqual(
      expect.arrayContaining([
        { payoutId: payoutOf(b.id), reason: 'admin' },
        { payoutId: payoutOf(c.id), reason: 'miner_suspended' },
        { payoutId: payoutOf(d.id), reason: 'address_changed' },
      ]),
    );

    const after = await batchOf(batch.id);
    const pa = after.payouts.find((p) => p.minerId === a.id);
    // $25 at $0.30/PRL = 83.33333333 PRL, rounded down to the grain.
    expect(pa).toMatchObject({ status: 'approved', amountGrains: 8_333_333_333n });
    expect(after).toMatchObject({
      status: 'approved',
      usdMicrosPerPrl: 300_000n,
      totalMicros: 25_000_000n,
      totalGrains: 8_333_333_333n,
    });
    const balances = await unpaidBalances(db, [a.id, b.id, c.id, d.id]);
    expect(balances.get(a.id)).toBe(0n);
    expect(balances.get(b.id)).toBe(12_345_678n);

    const again = await adminCall('POST', `/api/admin/payouts/${batch.id}/approve`, {
      usdPerPrl: '0.3',
    });
    expect(errorOf(again).code).toBe('batch_not_draft');
    expect(await db.ledgerEntry.count({ where: { type: 'payout' } })).toBe(1);

    // The miner sees it as scheduled, with no txid yet.
    const view = await app.inject({ url: '/api/miner/payouts', headers: bearer(a.token) });
    expect(view.json<{ data: { unpaidMicros: string; payouts: unknown[] } }>().data).toMatchObject({
      unpaidMicros: '0',
      payouts: [{ status: 'approved', amountGrains: '8333333333', txid: null }],
    });
  });

  it('starts the address hold when a miner changes the payout address', async () => {
    const m = await miner(1, 0n);
    await app.inject({
      method: 'PATCH',
      url: '/api/miner',
      headers: bearer(m.token),
      payload: { payoutAddress: addr(7) },
    });
    const view = await app.inject({ url: '/api/miner/payouts', headers: bearer(m.token) });
    const holdUntil = view.json<{ data: { holdUntil: string } }>().data.holdUntil;
    expect(new Date(holdUntil).getTime()).toBeGreaterThan(Date.now() + 47 * 3_600_000);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'miner.payout_address_changed' },
    });
    expect(audit.target).toBe(m.id);
  });
});

describe('payout signer', () => {
  it('pays an approved batch end to end, with an audit trail', async () => {
    const a = await miner(1, 25_000_000n);
    const b = await miner(2, 15_000_000n);
    await fundHotWallet([100_000_000_000n]);
    const id = await preparedAndApproved('0.25');

    expect(await runOnce(signerDeps())).toBe('signed');
    const batch = await batchOf(id);
    expect(batch.status).toBe('broadcast');
    expect(node.broadcasts).toEqual([batch.rawTx]);
    expect(batch.payouts.map((p) => p.status)).toEqual(['broadcast', 'broadcast']);
    expect(await runOnce(signerDeps())).toBe('idle');

    // The indexer sees it 6 blocks deep: confirmed.
    await db.chainTxOut.create({
      data: {
        txid: batch.txid ?? '',
        vout: 0,
        address: addr(1),
        valueGrains: 10_000_000_000n,
        scriptHex: minerWallet.address(RECEIVE, 1).scriptHex,
        height: 196,
      },
    });
    await scheduler().round(new Date(MONDAY.getTime() + 60_000));
    expect((await batchOf(id)).status).toBe('broadcast'); // 5 confirmations
    await db.chainBlock.create({
      data: { height: 201, hash: 'ff'.repeat(32), prevHash: 'c8', time: new Date(), txCount: 1 },
    });
    await redis.flushdb();
    await scheduler().round(new Date(MONDAY.getTime() + 120_000));
    const done = await batchOf(id);
    expect(done.status).toBe('confirmed');
    expect(done.payouts.map((p) => p.status)).toEqual(['confirmed', 'confirmed']);

    const view = await app.inject({ url: '/api/miner/payouts', headers: bearer(b.token) });
    expect(view.json<{ data: { payouts: unknown[] } }>().data.payouts).toEqual([
      expect.objectContaining({ status: 'confirmed', txid: done.txid, amountGrains: '6000000000' }),
    ]);
    expect((await unpaidBalances(db, [a.id])).get(a.id)).toBe(0n);

    const detail = await adminCall('GET', `/api/admin/payouts/${id}`);
    const history = detail.json<{ data: { history: { action: string }[] } }>().data.history;
    expect(history.map((h) => h.action)).toEqual([
      'payout.batch_prepared',
      'payout.batch_approved',
      'payout.batch_claimed',
      'payout.batch_broadcast',
      'payout.batch_confirmed',
    ]);
    const list = await adminCall('GET', '/api/admin/payouts');
    expect(list.json<{ data: { hotWallet: { spendableGrains: string } } }>().data).toMatchObject({
      config: { configured: true },
      hotWallet: { spendableGrains: '100000000000' },
    });

    // A later batch is not a first payout.
    await appendLedger(db, {
      idempotencyKey: 'miner_earning:more',
      minerId: a.id,
      type: 'miner_earning',
      amountMicros: 11_000_000n,
    });
    await redis.flushdb();
    await scheduler().round(new Date(MONDAY.getTime() + 7 * DAY));
    const next = await db.payout.findFirstOrThrow({ where: { status: 'pending' } });
    expect(next.firstPayout).toBe(false);
  });

  it('a refusal fails the batch and gives every miner their balance back', async () => {
    const a = await miner(1, 25_000_000n);
    await fundHotWallet([100_000_000_000n]);
    const id = await preparedAndApproved();
    const tight = signerDeps({
      caps: { maxPayoutGrains: 1n, maxBatchGrains: 1n, maxDailyGrains: 1n },
    });
    expect(await runOnce(tight)).toBe('refused');
    const batch = await batchOf(id);
    expect(batch.status).toBe('failed');
    expect(batch.failureReason).toMatch(/over_payout_cap/);
    expect(batch.payouts[0]?.status).toBe('failed');
    expect((await unpaidBalances(db, [a.id])).get(a.id)).toBe(25_000_000n);
    expect(await db.ledgerEntry.count({ where: { type: 'payout_reversal' } })).toBe(1);
    // The balance can go into a new batch.
    const again = await adminCall('POST', '/api/admin/payouts');
    expect(again.json<{ data: { created: boolean } }>().data.created).toBe(true);
  });

  it('fails the batch when the node rejects the transaction or the hot wallet is short', async () => {
    await miner(1, 25_000_000n);
    await fundHotWallet([100_000_000_000n]);
    const id = await preparedAndApproved();
    node.reject = { code: -26, message: 'bad-txns-inputs-missingorspent' };
    expect(await runOnce(signerDeps())).toBe('signed');
    expect(await batchOf(id)).toMatchObject({
      status: 'failed',
      failureReason: expect.stringMatching(/missingorspent/) as string,
    });

    node.reject = null;
    await db.chainTxOut.updateMany({ data: { valueGrains: 1_000n } });
    const id2 = (await adminCall('POST', '/api/admin/payouts')).json<{
      data: { batchId: string };
    }>().data.batchId;
    await adminCall('POST', `/api/admin/payouts/${id2}/approve`, { usdPerPrl: '0.25' });
    expect(await runOnce(signerDeps())).toBe('refused');
    expect((await batchOf(id2)).failureReason).toMatch(/insufficient_funds/);
  });

  it('rejects a transaction that does not pay exactly the batch', async () => {
    const a = await miner(1, 25_000_000n);
    await fundHotWallet([100_000_000_000n]);
    const id = await preparedAndApproved();
    const claimed = await app.inject({
      url: '/internal/payouts/next',
      headers: bearer(SIGNER_TOKEN),
    });
    expect(claimed.statusCode).toBe(200);
    // Pays the right address 1 grain less.
    const plan = planTransaction({
      network: 'regtest',
      utxos: [
        {
          txid: 'f0'.padEnd(64, 'f'),
          vout: 0,
          valueGrains: 100_000_000_000n,
          scriptHex: HOT_RECEIVE.scriptHex,
          chain: RECEIVE,
          index: 0,
        },
      ],
      recipients: [{ address: addr(1), grains: 9_999_999_999n }],
      feeRate: 2n,
      change: { address: HOT_CHANGE.address, chain: CHANGE, index: 0 },
    });
    const tx = hot.signTransaction(plan);
    const res = await app.inject({
      method: 'POST',
      url: `/internal/payouts/batches/${id}/report`,
      headers: bearer(SIGNER_TOKEN),
      payload: {
        outcome: 'signed',
        txid: tx.txid,
        rawTxHex: tx.hex,
        feeGrains: tx.feeGrains.toString(),
      },
    });
    expect(res.json<{ data: { status: string } }>().data.status).toBe('failed');
    expect((await batchOf(id)).failureReason).toMatch(/missing from the transaction/);
    expect(node.broadcasts).toEqual([]);
    expect((await unpaidBalances(db, [a.id])).get(a.id)).toBe(25_000_000n);
  });

  it('answers a repeated report idempotently, and refuses a second transaction', async () => {
    await miner(1, 25_000_000n);
    await fundHotWallet([100_000_000_000n]);
    const id = await preparedAndApproved();
    const deps = signerDeps();
    expect(await runOnce(deps)).toBe('signed');
    const entry = deps.journal.get(id);
    const report = (txid: string) =>
      app.inject({
        method: 'POST',
        url: `/internal/payouts/batches/${id}/report`,
        headers: bearer(SIGNER_TOKEN),
        payload: {
          outcome: 'signed',
          txid,
          rawTxHex: entry?.rawTxHex ?? '',
          feeGrains: entry?.feeGrains ?? '0',
        },
      });
    const same = await report(entry?.txid ?? '');
    expect(same.json<{ data: { status: string } }>().data.status).toBe('broadcast');
    const other = await report('ab'.repeat(32));
    expect(errorOf(other).code).toBe('batch_already_paid');
    expect(node.broadcasts).toHaveLength(1);
  });

  it('keeps the debits when the node is unreachable, and finishes on the signer’s retry', async () => {
    const m = await miner(1, 25_000_000n);
    await fundHotWallet([100_000_000_000n]);
    const id = await preparedAndApproved();
    const deps = signerDeps();
    node.unreachable.add('testmempoolaccept');
    await expect(runOnce(deps)).rejects.toThrow(/503/);
    const stuck = await batchOf(id);
    expect(stuck.status).toBe('signing');
    expect(stuck.txid).toBe(deps.journal.get(id)?.txid);

    // The transaction may be out there: a refusal now must not give the money back.
    const refused = await app.inject({
      method: 'POST',
      url: `/internal/payouts/batches/${id}/report`,
      headers: bearer(SIGNER_TOKEN),
      payload: { outcome: 'refused', code: 'x', message: 'changed my mind' },
    });
    expect(errorOf(refused).code).toBe('batch_tx_mismatch');
    expect((await unpaidBalances(db, [m.id])).get(m.id)).toBe(0n);

    node.unreachable.clear();
    expect(await runOnce(deps)).toBe('resent');
    expect((await batchOf(id)).status).toBe('broadcast');
    expect(node.broadcasts).toHaveLength(1);
    expect(await db.ledgerEntry.count({ where: { type: 'payout_reversal' } })).toBe(0);
  });

  it('requires the signer token, and signer keys before anything can be approved', async () => {
    const wrong = await app.inject({
      url: '/internal/payouts/next',
      headers: bearer('x'.repeat(43)),
    });
    expect(errorOf(wrong).code).toBe('invalid_signer_token');
    const none = await app.inject({ url: '/internal/payouts/next' });
    expect(none.statusCode).toBe(401);

    const bare = await buildTestApp();
    try {
      await miner(1, 25_000_000n);
      const adminId = (await db.user.findFirstOrThrow({ where: { role: 'admin' } })).id;
      const t = await signToken({ sub: adminId, aal: 'aal2' });
      await bare.app.inject({ method: 'POST', url: '/api/admin/payouts', headers: bearer(t) });
      const batch = await db.payoutBatch.findFirstOrThrow();
      const res = await bare.app.inject({
        method: 'POST',
        url: `/api/admin/payouts/${batch.id}/approve`,
        headers: bearer(t),
        payload: { usdPerPrl: '0.25' },
      });
      expect(errorOf(res).code).toBe('payouts_not_configured');
      const signer = await bare.app.inject({ url: '/internal/payouts/next' });
      expect(errorOf(signer).code).toBe('payouts_not_configured');
      expect(await db.ledgerEntry.count({ where: { type: 'payout' } })).toBe(0);
    } finally {
      await bare.app.close();
    }
  });

  it('keeps payout routes away from non-admins', async () => {
    const m = await miner(1, 25_000_000n);
    const res = await app.inject({ url: '/api/admin/payouts', headers: bearer(m.token) });
    expect(res.statusCode).toBe(403);
  });
});
