import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createApiClient, openJournal, runOnce } from '@nacre/payout-signer';
import { CHANGE, RECEIVE, WalletAccount } from '@nacre/wallet-core';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendLedger } from '../src/billing/ledger.js';
import { createIndexer, type ChainIndexer } from '../src/chain/indexer.js';
import { createPearlRpc, type PearlRpc } from '../src/chain/rpc.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import { createPayoutScheduler } from '../src/modules/payouts/scheduler.js';
import { unpaidBalances } from '../src/modules/payouts/service.js';
import { bearer, buildTestApp, enrollVerifiedFactor, resetDb, signToken } from './helpers.js';

/**
 * M12 acceptance against a REAL pearld on regtest (opt-in; CI skips it): an admin approves a
 * weekly batch, the real payout signer (its HTTP client, over a real socket) signs it from
 * the hot wallet, the API broadcasts it to the node, and after 6 mined blocks the batch is
 * confirmed, with the audit trail and the miners' ledger matching the chain.
 *
 * Needs the node mining to the first BIP-86 address of the public test mnemonic below past
 * coinbase maturity (101+ blocks; that address is the hot wallet here). See docs/SETUP.md.
 *
 *   PEARL_LIVE_RPC_URL=http://127.0.0.1:18334 PEARL_LIVE_RPC_USER=… PEARL_LIVE_RPC_PASS=…
 *   pnpm --filter @nacre/api exec vitest run test/payouts.regtest.live.test.ts
 */
const env = process.env;
const live = Boolean(env.PEARL_LIVE_RPC_URL);

// Public test vector (BIP-39). Test funds on a private regtest chain only.
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const hot = WalletAccount.fromMnemonic(MNEMONIC, 'regtest', 0);
const minerWallet = WalletAccount.fromMnemonic(MNEMONIC, 'regtest', 1);
const HOT = [hot.address(RECEIVE, 0).address, hot.address(CHANGE, 0).address];
const SIGNER_TOKEN = randomBytes(32).toString('base64url');
const BATCH_SEED = randomBytes(32);
const PRL = 100_000_000n;

describe.skipIf(!live)('regtest: weekly payout paid on a real chain', () => {
  let node: PearlRpc;
  let app: FastifyInstance;
  let db: Db;
  let redis: RedisClient;
  let indexer: ChainIndexer;
  let baseUrl: string;

  beforeAll(async () => {
    node = createPearlRpc({
      url: env.PEARL_LIVE_RPC_URL ?? '',
      user: env.PEARL_LIVE_RPC_USER ?? '',
      pass: env.PEARL_LIVE_RPC_PASS ?? '',
      timeoutMs: 180_000,
    });
    ({ app, db, redis } = await buildTestApp({
      chainRpc: node,
      envOverrides: {
        PEARL_NETWORK: 'regtest',
        PAYOUT_SIGNER_TOKEN: SIGNER_TOKEN,
        PAYOUT_BATCH_SIGNING_KEY: BATCH_SEED.toString('base64'),
        PAYOUT_HOT_WALLET_ADDRESSES: HOT.join(','),
        WALLET_RATE_LIMIT_RPM: '100000',
      },
    }));
    await resetDb(db);
    await redis.flushdb();
    indexer = createIndexer({ db, rpc: node, log: pino({ level: 'silent' }) });
    baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  }, 60_000);
  afterAll(async () => {
    await app.close();
  });

  it('prepares, approves, signs, broadcasts and confirms a batch, with an audit trail', async () => {
    await indexer.syncOnce();

    // Two miners owed $25 and $40, addresses set three days ago.
    const adminId = randomUUID();
    await db.user.create({ data: { id: adminId, email: 'admin@nacre.test', role: 'admin' } });
    await enrollVerifiedFactor(db, adminId);
    const admin = await signToken({ sub: adminId, email: 'admin@nacre.test', aal: 'aal2' });
    const owed = [25_000_000n, 40_000_000n];
    const miners = [];
    for (const [i, micros] of owed.entries()) {
      const userId = randomUUID();
      await db.user.create({ data: { id: userId, email: `miner${String(i)}@nacre.test` } });
      const m = await db.miner.create({
        data: {
          userId,
          displayName: `Miner ${String(i)}`,
          status: 'active',
          payoutAddress: minerWallet.address(RECEIVE, i).address,
          payoutAddressChangedAt: new Date(Date.now() - 72 * 3_600_000),
        },
      });
      await appendLedger(db, {
        idempotencyKey: `miner_earning:live-${m.id}`,
        minerId: m.id,
        type: 'miner_earning',
        amountMicros: micros,
      });
      miners.push({ ...m, token: await signToken({ sub: userId, aal: 'aal2' }) });
    }
    const adminCall = (method: 'GET' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, headers: bearer(admin), ...(payload ? { payload } : {}) });

    // The hot wallet is funded by mature coinbase outputs.
    const overview = (await adminCall('GET', '/api/admin/payouts')).json<{
      data: { config: { configured: boolean }; hotWallet: { spendableGrains: string } };
    }>().data;
    expect(overview.config.configured).toBe(true);
    expect(BigInt(overview.hotWallet.spendableGrains)).toBeGreaterThan(100n * PRL);

    // Admin prepares and approves at $2.50 per PRL: $25 → 10 PRL, $40 → 16 PRL.
    const prepared = await adminCall('POST', '/api/admin/payouts');
    const { batchId } = prepared.json<{ data: { batchId: string } }>().data;
    const approved = await adminCall('POST', `/api/admin/payouts/${batchId}/approve`, {
      usdPerPrl: '2.50',
    });
    expect(approved.statusCode).toBe(200);

    // The real signer, over HTTP.
    const result = await runOnce({
      api: createApiClient({ baseUrl, token: SIGNER_TOKEN }),
      account: hot,
      network: 'regtest',
      publicKey: ed25519.getPublicKey(new Uint8Array(BATCH_SEED)),
      caps: {
        maxPayoutGrains: 1_000n * PRL,
        maxBatchGrains: 10_000n * PRL,
        maxDailyGrains: 10_000n * PRL,
      },
      maxFeeRate: 100n,
      journal: openJournal(mkdtempSync(join(tmpdir(), 'signer-live-'))),
    });
    expect(result).toBe('signed');
    const broadcast = await db.payoutBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(broadcast.status).toBe('broadcast');
    const txid = broadcast.txid ?? '';
    // The node has it.
    expect(await node.call<string[]>('getrawmempool')).toContain(txid);

    // Six blocks later the scheduler confirms it.
    for (let i = 0; i < 6; i++) await node.call('generate', [1]);
    await indexer.syncOnce();
    await createPayoutScheduler({
      db,
      redis,
      rpc: node,
      minMicros: 10_000_000n,
      holdHours: 48,
      confirmations: 6,
    }).round();
    const done = await db.payoutBatch.findUniqueOrThrow({
      where: { id: batchId },
      include: { payouts: true },
    });
    expect(done.status).toBe('confirmed');
    expect(done.payouts.map((p) => p.status)).toEqual(['confirmed', 'confirmed']);

    // The chain paid each miner exactly what the batch says.
    for (const [i, expected] of [10n * PRL, 16n * PRL].entries()) {
      const outs = await db.chainTxOut.findMany({
        where: { txid, address: minerWallet.address(RECEIVE, i).address },
      });
      expect(outs.map((o) => o.valueGrains)).toEqual([expected]);
    }
    // Their earnings are paid out, and the miner console shows the transaction.
    const balances = await unpaidBalances(
      db,
      miners.map((m) => m.id),
    );
    expect(miners.map((m) => balances.get(m.id))).toEqual([0n, 0n]);
    const mine = (
      await app.inject({
        method: 'GET',
        url: '/api/miner/payouts',
        headers: bearer(miners[0]?.token ?? ''),
      })
    ).json<{ data: { payouts: { status: string; txid: string; amountGrains: string }[] } }>().data
      .payouts;
    expect(mine).toEqual([
      expect.objectContaining({ status: 'confirmed', txid, amountGrains: String(10n * PRL) }),
    ]);

    // Audit trail, in order.
    const detail = (await adminCall('GET', `/api/admin/payouts/${batchId}`)).json<{
      data: { history: { action: string }[] };
    }>().data;
    expect(detail.history.map((h) => h.action)).toEqual([
      'payout.batch_prepared',
      'payout.batch_approved',
      'payout.batch_claimed',
      'payout.batch_broadcast',
      'payout.batch_confirmed',
    ]);
    process.stdout.write(`live payout: batch ${batchId} paid in tx ${txid}\n`);
  }, 1_800_000);
});
