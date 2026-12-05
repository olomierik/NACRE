import { bech32m } from '@scure/base';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createIndexer, type ChainIndexer } from '../src/chain/indexer.js';
import { createPearlRpc, type PearlRpc } from '../src/chain/rpc.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import { buildTestApp, errorOf, resetDb } from './helpers.js';
import { makeTx, startFakePearld, type FakePearld } from './fake-pearld.js';

const addr = (n: number, version = 1) =>
  bech32m.encode('rprl', [version, ...bech32m.toWords(new Uint8Array(32).fill(n))]);
const ALICE = addr(1);
const BOB = addr(2);
const MAINNET_ADDR = bech32m.encode('prl', [1, ...bech32m.toWords(new Uint8Array(32).fill(3))]);

let node: FakePearld;
let rpc: PearlRpc;
let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let logs: string[];
let indexer: ChainIndexer;

beforeAll(async () => {
  node = await startFakePearld();
  rpc = createPearlRpc({ url: node.url, user: 'u', pass: 'p', retries: 0 });
  ({ app, db, redis, logs } = await buildTestApp({
    chainRpc: rpc,
    captureLogs: true,
    envOverrides: { LOG_LEVEL: 'trace', PEARL_NETWORK: 'regtest' },
  }));
  indexer = createIndexer({ db, rpc, log: pino({ level: 'silent' }) });
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  node.blocks.length = 0;
  node.mempool = [];
  node.peers = [];
  node.broadcasts.length = 0;
  node.reject = null;
  node.feeRate = '0.00002000';
});
afterAll(async () => {
  // Wallet addresses are never written to logs.
  const all = logs.join('\n');
  for (const a of [ALICE, BOB]) expect(all).not.toContain(a);
  await app.close();
  await node.close();
});

const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });

/** Alice gets a coinbase-matured-style payment and a pending one; Bob is paid from Alice. */
async function scenario() {
  const b0 = node.mine();
  const fund = makeTx({
    inputs: [{ txid: b0.txs[0]?.txid ?? '', vout: 0 }],
    outputs: [
      { address: ALICE, grains: 3_000_000_000n },
      { address: ALICE, grains: 1_999_990_000n },
    ],
  });
  node.mine([fund]);
  const payBob = makeTx({
    inputs: [{ txid: fund.txid, vout: 0 }],
    outputs: [
      { address: BOB, grains: 1_000_000_000n },
      { address: ALICE, grains: 1_999_980_000n },
    ],
  });
  node.mempool.push(payBob);
  await indexer.syncOnce();
  return { fund, payBob };
}

describe('/wallet API', () => {
  it('reports the tip and whether the index has caught up', async () => {
    node.mine();
    node.mine();
    let tip = (await app.inject({ method: 'GET', url: '/wallet/tip' })).json<{
      synced: boolean;
      nodeHeight: number;
    }>();
    expect(tip).toMatchObject({ synced: false, nodeHeight: 1 });
    await indexer.syncOnce();
    tip = (await app.inject({ method: 'GET', url: '/wallet/tip' })).json();
    expect(tip).toMatchObject({
      network: 'regtest',
      height: 1,
      nodeHeight: 1,
      networkHeight: null,
      nodeSynced: true,
      synced: true,
    });
  });

  it('is not synced while the node trails its peers, even with the index caught up', async () => {
    const t = await buildTestApp({ chainRpc: rpc, envOverrides: { PEARL_NETWORK: 'mainnet' } });
    const tipOf = async () =>
      (await t.app.inject({ method: 'GET', url: '/wallet/tip' })).json<Record<string, unknown>>();
    try {
      node.mine();
      node.mine();
      await indexer.syncOnce();

      node.peers = [{ startingheight: 500 }, { startingheight: 480, currentheight: 500 }];
      expect(await tipOf()).toMatchObject({
        network: 'mainnet',
        height: 1,
        nodeHeight: 1,
        networkHeight: 500,
        nodeSynced: false,
        synced: false,
      });

      node.peers = [{ startingheight: 0, currentheight: 1 }, { startingheight: 1 }];
      expect(await tipOf()).toMatchObject({ networkHeight: 1, nodeSynced: true, synced: true });

      // No peers: the node can't know it is current.
      node.peers = [];
      expect(await tipOf()).toMatchObject({
        networkHeight: null,
        nodeSynced: false,
        synced: false,
      });
    } finally {
      await t.app.close();
    }
  });

  it('returns spendable outputs, excluding ones a pending payment already spends', async () => {
    const { fund, payBob } = await scenario();
    const res = await post('/wallet/utxos', { addresses: [ALICE, ALICE.toUpperCase()] });
    expect(res.statusCode).toBe(200);
    const { utxos, tipHeight } = res.json<{
      tipHeight: number;
      utxos: {
        txid: string;
        vout: number;
        valueGrains: string;
        confirmations: number;
        spendable: boolean;
      }[];
    }>();
    expect(tipHeight).toBe(1);
    // fund:0 is spent by the pending payBob, so it's gone; fund:1 and payBob's change remain.
    expect(utxos.map((u) => [u.txid, u.vout, u.valueGrains, u.confirmations])).toEqual([
      [fund.txid, 1, '1999990000', 1],
      [payBob.txid, 1, '1999980000', 0],
    ]);
    expect(utxos.every((u) => u.spendable)).toBe(true);
  });

  it('marks immature coinbase outputs unspendable', async () => {
    const miner = addr(9);
    node.blocks.length = 0;
    const cb = makeTx({ inputs: [], outputs: [{ address: miner, grains: 5_000_000_000n }] }, 'x');
    node.mine([cb]); // a second "coinbase-like" tx in block 0 for test purposes
    await indexer.syncOnce();
    const { utxos } = (await post('/wallet/utxos', { addresses: [miner] })).json<{
      utxos: { coinbase: boolean; spendable: boolean }[];
    }>();
    expect(utxos).toEqual([expect.objectContaining({ coinbase: true, spendable: false })]);
  });

  it('lists history with received, sent and net amounts, pending first', async () => {
    const { fund, payBob } = await scenario();
    const { transactions } = (await post('/wallet/history', { addresses: [ALICE] })).json<{
      transactions: {
        txid: string;
        height: number | null;
        receivedGrains: string;
        sentGrains: string;
        netGrains: string;
      }[];
    }>();
    expect(transactions).toEqual([
      expect.objectContaining({
        txid: payBob.txid,
        height: null,
        receivedGrains: '1999980000',
        sentGrains: '3000000000',
        netGrains: '-1000020000', // 10 PRL to Bob + 0.0002 PRL fee
      }),
      expect.objectContaining({ txid: fund.txid, height: 1, netGrains: '4999990000' }),
    ]);
  });

  it('reports which addresses have ever received coins', async () => {
    await scenario();
    const res = await post('/wallet/used-addresses', { addresses: [BOB, addr(7), ALICE] });
    expect(res.json()).toEqual({ used: [BOB, ALICE] });
  });

  it('validates addresses without echoing them', async () => {
    const wrongNet = await post('/wallet/utxos', { addresses: [MAINNET_ADDR] });
    expect(errorOf(wrongNet)).toMatchObject({
      code: 'invalid_address',
      message: 'Invalid address: This is a Pearl mainnet address; this wallet is on regtest.',
    });
    expect(wrongNet.body).not.toContain(MAINNET_ADDR);
    expect((await post('/wallet/utxos', { addresses: ['0xdeadbeef'] })).statusCode).toBe(400);
    expect((await post('/wallet/utxos', { addresses: [] })).statusCode).toBe(400);
    const tooMany = Array.from({ length: 201 }, (_, i) => addr(i % 250));
    expect((await post('/wallet/utxos', { addresses: tooMany })).statusCode).toBe(400);
  });

  it('estimates fees in grains per vbyte from the node, never below min relay', async () => {
    const res = await app.inject({ method: 'GET', url: '/wallet/fee-estimate' });
    // 0.00002000 PRL/kB = 2000 grains/kB = 2 grains/vB.
    expect(res.json()).toEqual({
      unit: 'grains/vB',
      fast: '2',
      normal: '2',
      slow: '2',
      minRelay: '1',
    });
    node.feeRate = '-1';
    expect((await app.inject({ method: 'GET', url: '/wallet/fee-estimate' })).json()).toMatchObject(
      { normal: '1' },
    );
  });

  it('broadcasts signed transactions and maps node rejections', async () => {
    const ok = await post('/wallet/broadcast', { rawTxHex: '0100000000010aBC' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ txid: string }>().txid).toMatch(/^[0-9a-f]{64}$/);
    expect(node.broadcasts).toEqual(['0100000000010abc']);
    // Retrying a broadcast the node already has succeeds with the same txid (idempotent).
    const retry = await post('/wallet/broadcast', { rawTxHex: '0100000000010abc' });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(ok.json());
    expect(node.broadcasts).toHaveLength(1);

    node.reject = { code: -26, message: 'min relay fee not met' };
    const rejected = await post('/wallet/broadcast', { rawTxHex: 'abcd' });
    expect(errorOf(rejected)).toMatchObject({
      code: 'tx_rejected',
      message: 'Transaction rejected by the network: min relay fee not met',
    });
    expect(node.broadcasts).toHaveLength(1);

    expect((await post('/wallet/broadcast', { rawTxHex: 'xyz' })).statusCode).toBe(400);
    expect((await post('/wallet/broadcast', { rawTxHex: 'abc' })).statusCode).toBe(400);
  });
});

describe('/wallet API without a node or over the limit', () => {
  it('returns 503 when the chain is not configured', async () => {
    const t = await buildTestApp({ chainRpc: null });
    try {
      const res = await t.app.inject({ method: 'GET', url: '/wallet/tip' });
      expect(errorOf(res).code).toBe('chain_unavailable');
    } finally {
      await t.app.close();
    }
  });

  it('rate limits per IP', async () => {
    const t = await buildTestApp({ chainRpc: rpc, envOverrides: { WALLET_RATE_LIMIT_RPM: '3' } });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) {
        codes.push((await t.app.inject({ method: 'GET', url: '/wallet/fee-estimate' })).statusCode);
      }
      expect(codes).toEqual([200, 200, 200, 429, 429]);
    } finally {
      await t.app.close();
    }
  });
});
