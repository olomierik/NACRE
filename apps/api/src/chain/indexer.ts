import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '../generated/prisma/client.js';
import type { Db } from '../lib/db.js';
import { prlToGrains } from './amount.js';
import { PearlRpcError, RpcCode, type PearlRpc } from './rpc.js';

/**
 * Chain indexer (ARCH VERIFY 2: Pearl has no Electrum-style server, so we index from the
 * node). Shapes from pearl-research-labs/pearl@88b0d21: `getblock <hash> 2` returns full
 * transactions in `rawtx` (node/btcjson/chainsvrresults.go GetBlockVerboseResult), vout
 * values are exact 8-decimal numbers (node/rpc_amount.go), coinbase inputs carry a
 * non-empty `coinbase` field.
 *
 * Every output is indexed (not only registered addresses), so a wallet restored from its
 * seed sees full history immediately. Reorgs are handled by walking back to the fork point.
 *
 * Blocks are indexed in batches (one database transaction per BATCH_BLOCKS), so the index
 * catches up faster than the node syncs. That matters on a pruned node
 * (`--prune`, infra/pearld PEARL_PRUNE_MIB): it deletes old block data, so the indexer must
 * read every block before the node prunes it. Pearl keeps the proof certificate with the
 * block data, not in the never-pruned block index (pearl@81327bd
 * node/blockchain/chainio.go dbStoreBlock / dbFetchCertificate).
 */

/** Blocks per database transaction. */
export const BATCH_BLOCKS = 100;
/** Concurrent getblock calls while fetching a batch. */
const FETCH_CONCURRENCY = 8;
/** Rows per bulk statement. */
const CHUNK = 5_000;
interface RpcVin {
  coinbase?: string;
  txid?: string;
  vout?: number;
}
interface RpcVout {
  value: string | number;
  n: number;
  scriptPubKey: { hex?: string; address?: string; addresses?: string[]; type: string };
}
export interface RpcTx {
  txid: string;
  vin: RpcVin[];
  vout: RpcVout[];
}
interface RpcBlock {
  hash: string;
  height: number;
  previousblockhash?: string;
  time: number;
  rawtx?: RpcTx[];
}

type Tx = Prisma.TransactionClient;

const addressOf = (v: RpcVout) => v.scriptPubKey.address ?? v.scriptPubKey.addresses?.[0] ?? null;

function outputsOf(tx: RpcTx, height: number | null): Prisma.ChainTxOutCreateManyInput[] {
  const coinbase = tx.vin.some((i) => Boolean(i.coinbase));
  return tx.vout.map((o) => ({
    txid: tx.txid,
    vout: o.n,
    address: addressOf(o),
    valueGrains: prlToGrains(o.value),
    scriptHex: o.scriptPubKey.hex ?? '',
    height,
    coinbase,
  }));
}

const spendsOf = (tx: RpcTx) =>
  tx.vin.flatMap((i, vin) =>
    i.coinbase || !i.txid || i.vout === undefined ? [] : [{ txid: i.txid, vout: i.vout, vin }],
  );

/** Marks the outputs spent by confirmed transactions, in bulk (prevouts must be indexed). */
async function applyBlockSpends(db: Tx, blocks: readonly RpcBlock[]): Promise<void> {
  const rows = blocks.flatMap((b) =>
    (b.rawtx ?? []).flatMap((t) =>
      spendsOf(t).map((i) => ({ ...i, spender: t.txid, height: b.height })),
    ),
  );
  for (let at = 0; at < rows.length; at += CHUNK) {
    const part = rows.slice(at, at + CHUNK);
    await db.$executeRaw`
      UPDATE chain_txouts o
      SET spent_by_txid = i.spender, spent_by_vin = i.vin, spent_height = i.height
      FROM unnest(${part.map((i) => i.txid)}::text[], ${part.map((i) => i.vout)}::int[],
                  ${part.map((i) => i.vin)}::int[], ${part.map((i) => i.spender)}::text[],
                  ${part.map((i) => i.height)}::int[]) AS i(txid, vout, vin, spender, height)
      WHERE o.txid = i.txid AND o.vout = i.vout`;
  }
}

/** Mark the outputs spent by `tx`'s inputs (prevouts must already be indexed). */
async function applySpends(db: Tx, tx: RpcTx, height: number | null): Promise<void> {
  const inputs = spendsOf(tx);
  if (inputs.length === 0) return;
  await db.$executeRaw`
    UPDATE chain_txouts o
    SET spent_by_txid = ${tx.txid}, spent_by_vin = i.vin, spent_height = ${height}
    FROM unnest(${inputs.map((i) => i.txid)}::text[], ${inputs.map((i) => i.vout)}::int[],
                ${inputs.map((i) => i.vin)}::int[]) AS i(txid, vout, vin)
    WHERE o.txid = i.txid AND o.vout = i.vout`;
}

export interface IndexerDeps {
  db: Db;
  rpc: PearlRpc;
  log: FastifyBaseLogger;
}

export function createIndexer(deps: IndexerDeps) {
  const { db, rpc } = deps;

  /** Undo everything at `height` and above (reorg). Mempool state is rebuilt afterwards. */
  async function rollbackFrom(height: number): Promise<void> {
    await db.$transaction(async (tx) => {
      await tx.chainTxOut.updateMany({
        where: { spentHeight: { gte: height } },
        data: { spentByTxid: null, spentByVin: null, spentHeight: null },
      });
      await tx.chainTxOut.deleteMany({ where: { height: { gte: height } } });
      await tx.chainBlock.deleteMany({ where: { height: { gte: height } } });
    });
  }

  /**
   * Fetches the blocks at `from`..`to`, stopping early where they stop extending
   * `prevHash` (the node switched branches mid-batch; the next pass handles it).
   */
  async function fetchBlocks(from: number, to: number, prevHash: string | null) {
    const heights = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const blocks: RpcBlock[] = [];
    for (let i = 0; i < heights.length; i += FETCH_CONCURRENCY) {
      blocks.push(
        ...(await Promise.all(
          heights.slice(i, i + FETCH_CONCURRENCY).map(async (h) => {
            const hash = await rpc.call<string>('getblockhash', [h]);
            try {
              return await rpc.call<RpcBlock>('getblock', [hash, 2]);
            } catch (e) {
              // A pruned node answers "block not found" for blocks it has deleted.
              if (e instanceof PearlRpcError && e.code === RpcCode.InvalidAddressOrKey) {
                deps.log.error(
                  { height: h, code: e.code },
                  'the node no longer has this block (pruned?): the chain index cannot continue. Resync the node with an empty volume, or raise its prune target.',
                );
              }
              throw e;
            }
          }),
        )),
      );
    }
    const linked: RpcBlock[] = [];
    let prev = prevHash;
    for (const block of blocks) {
      if (prev !== null && block.previousblockhash !== prev) break;
      linked.push(block);
      prev = block.hash;
    }
    return linked;
  }

  /** Indexes consecutive blocks in one database transaction. */
  async function indexBlocks(blocks: readonly RpcBlock[]): Promise<void> {
    if (blocks.length === 0) return;
    const txs = blocks.flatMap((b) => b.rawtx ?? []);
    const txids = txs.map((t) => t.txid);
    await db.$transaction(
      async (tx) => {
        // These transactions may already be indexed from the mempool: replace them.
        for (let i = 0; i < txids.length; i += CHUNK) {
          const part = txids.slice(i, i + CHUNK);
          await tx.chainTxOut.updateMany({
            where: { spentByTxid: { in: part } },
            data: { spentByTxid: null, spentByVin: null, spentHeight: null },
          });
          await tx.chainTxOut.deleteMany({ where: { txid: { in: part } } });
        }
        // Outputs first (a transaction can spend an output created earlier in the batch).
        const outputs = blocks.flatMap((b) =>
          (b.rawtx ?? []).flatMap((t) => outputsOf(t, b.height)),
        );
        for (let i = 0; i < outputs.length; i += CHUNK) {
          await tx.chainTxOut.createMany({ data: outputs.slice(i, i + CHUNK) });
        }
        await applyBlockSpends(tx, blocks);
        await tx.chainBlock.createMany({
          data: blocks.map((b) => ({
            height: b.height,
            hash: b.hash,
            prevHash: b.previousblockhash ?? '',
            time: new Date(b.time * 1000),
            txCount: (b.rawtx ?? []).length,
          })),
        });
      },
      { timeout: 120_000 },
    );
  }

  /** Rebuild unconfirmed state from the node's current mempool. */
  async function syncMempool(): Promise<number> {
    const txids = await rpc.call<string[]>('getrawmempool', [false]);
    const txs: RpcTx[] = [];
    for (const txid of txids) {
      try {
        txs.push(await rpc.call<RpcTx>('getrawtransaction', [txid, 1]));
      } catch (e) {
        // Mined or evicted between the two calls.
        if (e instanceof PearlRpcError && e.code === RpcCode.InvalidAddressOrKey) continue;
        throw e;
      }
    }
    await db.$transaction(async (tx) => {
      await tx.chainTxOut.updateMany({
        where: { spentByTxid: { not: null }, spentHeight: null },
        data: { spentByTxid: null, spentByVin: null },
      });
      await tx.chainTxOut.deleteMany({ where: { height: null } });
      await tx.chainTxOut.createMany({ data: txs.flatMap((t) => outputsOf(t, null)) });
      // Parents before children is not guaranteed; outputs are all inserted first.
      for (const t of txs) await applySpends(tx, t, null);
    });
    return txs.length;
  }

  /**
   * One sync pass: roll back any blocks the node no longer has on its best chain, index new
   * blocks up to the tip, then refresh the mempool. Returns what changed.
   */
  async function syncOnce(): Promise<{
    tip: number;
    indexed: number;
    rolledBack: number;
    mempool: number;
  }> {
    const nodeTip = await rpc.call<number>('getblockcount');
    const ours = await db.chainBlock.findFirst({ orderBy: { height: 'desc' } });
    let height = ours ? Math.min(ours.height, nodeTip) : -1;
    let rolledBack = 0;
    // Walk back to the last block both chains agree on.
    while (height >= 0) {
      const mine = await db.chainBlock.findUnique({ where: { height } });
      const theirs = await rpc.call<string>('getblockhash', [height]);
      if (mine?.hash === theirs) break;
      height--;
    }
    if (ours && height < ours.height) {
      rolledBack = ours.height - height;
      deps.log.warn({ from: ours.height, to: height }, 'chain reorg: rolling back');
      await rollbackFrom(height + 1);
    }
    let indexed = 0;
    let prevHash =
      height >= 0 ? ((await db.chainBlock.findUnique({ where: { height } }))?.hash ?? null) : null;
    for (let from = height + 1; from <= nodeTip; from += BATCH_BLOCKS) {
      const to = Math.min(from + BATCH_BLOCKS - 1, nodeTip);
      const blocks = await fetchBlocks(from, to, prevHash);
      await indexBlocks(blocks);
      indexed += blocks.length;
      // The node moved to another branch while we were fetching: the next pass fixes it.
      if (blocks.length < to - from + 1) break;
      prevHash = blocks[blocks.length - 1]?.hash ?? prevHash;
      if (nodeTip - to > BATCH_BLOCKS) {
        deps.log.info({ height: to, nodeTip }, 'chain index catching up');
      }
    }
    const mempool = await syncMempool();
    return { tip: nodeTip, indexed, rolledBack, mempool };
  }

  let timer: NodeJS.Timeout | null = null;
  let running = false;
  return {
    syncOnce,
    /** Poll the node every `intervalMs`; passes never overlap. */
    start(intervalMs = 2_000): void {
      const tick = async () => {
        if (running) return;
        running = true;
        try {
          const r = await syncOnce();
          if (r.indexed || r.rolledBack) deps.log.info(r, 'chain index updated');
        } catch (err) {
          deps.log.error({ err }, 'chain indexer pass failed');
        } finally {
          running = false;
        }
      };
      void tick();
      timer = setInterval(() => void tick(), intervalMs);
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
export type ChainIndexer = ReturnType<typeof createIndexer>;
