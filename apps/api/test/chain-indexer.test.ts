import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BATCH_BLOCKS, createIndexer, type ChainIndexer } from '../src/chain/indexer.js';
import { createPearlRpc, type PearlRpc } from '../src/chain/rpc.js';
import { createDb, type Db } from '../src/lib/db.js';
import { resetDb } from './helpers.js';
import { TEST_DATABASE_URL } from './global-setup.js';
import { makeTx, startFakePearld, type FakePearld } from './fake-pearld.js';

let node: FakePearld;
let db: Db;
let rpc: PearlRpc;
let indexer: ChainIndexer;

const ALICE = 'rprl1palice';
const BOB = 'rprl1pbob';

beforeAll(() => {
  db = createDb(TEST_DATABASE_URL);
});
beforeEach(async () => {
  await resetDb(db);
  node = await startFakePearld();
  rpc = createPearlRpc({ url: node.url, user: 'u', pass: 'p', retries: 0 });
  indexer = createIndexer({ db, rpc, log: pino({ level: 'silent' }) });
});
afterAll(async () => {
  await node.close();
  await db.$disconnect();
});

const unspent = (address: string) =>
  db.chainTxOut.findMany({
    where: { address, spentByTxid: null },
    orderBy: { valueGrains: 'asc' },
  });

describe('chain indexer', () => {
  it('indexes blocks, outputs and spends with exact amounts', async () => {
    const genesis = node.mine();
    const fund = makeTx({
      inputs: [{ txid: genesis.txs[0]?.txid ?? '', vout: 0 }],
      outputs: [
        { address: ALICE, grains: 2_099_999_999_999_999_999n }, // beyond float precision
        { address: null, grains: 0n }, // OP_RETURN-style
      ],
    });
    node.mine([fund]);
    const r = await indexer.syncOnce();
    expect(r).toMatchObject({ tip: 1, indexed: 2, rolledBack: 0, mempool: 0 });
    expect(await db.chainBlock.count()).toBe(2);
    const [out] = await unspent(ALICE);
    expect(out).toMatchObject({ txid: fund.txid, vout: 0, height: 1, coinbase: false });
    expect(out?.valueGrains).toBe(2_099_999_999_999_999_999n);
    // The genesis coinbase output is now spent by `fund`.
    const cb = await db.chainTxOut.findUniqueOrThrow({
      where: { txid_vout: { txid: genesis.txs[0]?.txid ?? '', vout: 0 } },
    });
    expect(cb).toMatchObject({
      coinbase: true,
      spentByTxid: fund.txid,
      spentByVin: 0,
      spentHeight: 1,
    });
    // Running again changes nothing.
    expect(await indexer.syncOnce()).toMatchObject({ indexed: 0, rolledBack: 0 });
  });

  it('tracks mempool transactions until they confirm', async () => {
    const b0 = node.mine();
    const pay = makeTx({
      inputs: [{ txid: b0.txs[0]?.txid ?? '', vout: 0 }],
      outputs: [
        { address: BOB, grains: 1_000_000_000n },
        { address: ALICE, grains: 3_999_990_000n },
      ],
    });
    node.mempool.push(pay);
    expect((await indexer.syncOnce()).mempool).toBe(1);
    const [pending] = await unspent(BOB);
    expect(pending?.height).toBeNull();
    const cb = await db.chainTxOut.findUniqueOrThrow({
      where: { txid_vout: { txid: b0.txs[0]?.txid ?? '', vout: 0 } },
    });
    expect(cb).toMatchObject({ spentByTxid: pay.txid, spentHeight: null });

    // Evicted from the mempool without confirming: the pending state disappears.
    node.mempool = [];
    await indexer.syncOnce();
    expect(await unspent(BOB)).toHaveLength(0);
    expect(
      (
        await db.chainTxOut.findUniqueOrThrow({
          where: { txid_vout: { txid: b0.txs[0]?.txid ?? '', vout: 0 } },
        })
      ).spentByTxid,
    ).toBeNull();

    // Re-broadcast and confirmed.
    node.mempool.push(pay);
    await indexer.syncOnce();
    node.mine([pay]);
    await indexer.syncOnce();
    const [confirmed] = await unspent(BOB);
    expect(confirmed).toMatchObject({ txid: pay.txid, height: 1 });
    expect(await db.chainTxOut.count({ where: { txid: pay.txid } })).toBe(2);
  });

  it('rolls back a reorged block and follows the new branch', async () => {
    const b0 = node.mine();
    const payBob = makeTx({
      inputs: [{ txid: b0.txs[0]?.txid ?? '', vout: 0 }],
      outputs: [{ address: BOB, grains: 4_999_000_000n }],
    });
    node.mine([payBob]);
    await indexer.syncOnce();
    expect(await unspent(BOB)).toHaveLength(1);

    // Competing branch: block 1 replaced by one that pays Alice instead, then extended.
    node.rewind(1);
    const payAlice = makeTx({
      inputs: [{ txid: b0.txs[0]?.txid ?? '', vout: 0 }],
      outputs: [{ address: ALICE, grains: 4_999_000_000n }],
    });
    node.mine([payAlice], 'fork');
    node.mine([], 'fork');
    const r = await indexer.syncOnce();
    expect(r).toMatchObject({ rolledBack: 1, indexed: 2, tip: 2 });
    expect(await unspent(BOB)).toHaveLength(0);
    expect(await unspent(ALICE)).toHaveLength(1);
    const cb = await db.chainTxOut.findUniqueOrThrow({
      where: { txid_vout: { txid: b0.txs[0]?.txid ?? '', vout: 0 } },
    });
    expect(cb.spentByTxid).toBe(payAlice.txid);
    const hashes = (await db.chainBlock.findMany({ orderBy: { height: 'asc' } })).map(
      (b) => b.hash,
    );
    expect(hashes).toEqual(node.blocks.map((b) => b.hash));
  });

  it('catches up across several batches, with spends that cross a batch boundary', async () => {
    const b0 = node.mine();
    for (let i = 1; i < BATCH_BLOCKS + 5; i++) node.mine();
    // Spent in the first block of the next batch, created in the last block of this one.
    const early = makeTx({
      inputs: [{ txid: b0.txs[0]?.txid ?? '', vout: 0 }],
      outputs: [{ address: ALICE, grains: 4_000_000_000n }],
    });
    node.mine([early]); // height BATCH_BLOCKS + 5
    const later = makeTx({
      inputs: [{ txid: early.txid, vout: 0 }],
      outputs: [{ address: BOB, grains: 3_999_000_000n }],
    });
    node.mine([later]);
    for (let i = 0; i < BATCH_BLOCKS; i++) node.mine();
    const tip = node.blocks.length - 1;

    const r = await indexer.syncOnce();
    expect(r).toMatchObject({ tip, indexed: tip + 1, rolledBack: 0 });
    expect(await db.chainBlock.count()).toBe(tip + 1);
    const hashes = (await db.chainBlock.findMany({ orderBy: { height: 'asc' } })).map(
      (b) => b.hash,
    );
    expect(hashes).toEqual(node.blocks.map((b) => b.hash));
    expect(await unspent(ALICE)).toHaveLength(0);
    const [bob] = await unspent(BOB);
    expect(bob).toMatchObject({ txid: later.txid, height: BATCH_BLOCKS + 6 });
    const spentEarly = await db.chainTxOut.findUniqueOrThrow({
      where: { txid_vout: { txid: early.txid, vout: 0 } },
    });
    expect(spentEarly).toMatchObject({ spentByTxid: later.txid, spentHeight: BATCH_BLOCKS + 6 });
  }, 60_000);
});
