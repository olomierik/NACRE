import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { checkAddress, type PearlNetwork } from '@nacre/wallet-core';
import { z } from 'zod';
import { prlToGrains } from '../../chain/amount.js';
import { broadcastTx } from '../../chain/broadcast.js';
import { PearlRpcError, type PearlRpc } from '../../chain/rpc.js';
import { networkHeightFromPeers, nodeIsSynced, type PeerHeights } from '../../chain/sync-status.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import type { RedisClient } from '../../lib/redis.js';
import { consume } from '../inference/rate-limit.js';

/**
 * Public wallet chain API (ARCHITECTURE "Wallet chain API"): no auth, rate limited per IP.
 * The wallet is non-custodial, so these only read the chain index or relay an
 * already-signed transaction. Addresses travel in POST bodies (never URLs) and are never
 * logged.
 */
export interface WalletDeps {
  db: Db;
  redis: RedisClient;
  rpc: PearlRpc | null;
  network: PearlNetwork;
  ratePerMinute: number;
}

/** Same on every network (pearl-research-labs/pearl@88b0d21 node/chaincfg/params.go). */
export const COINBASE_MATURITY = 100;
const MAX_ADDRESSES = 200;
const MAX_TX_HEX = 800_000; // 400 kB
/** Default min relay fee: 1000 grains/kB = 1 grain/vB (node/mempool/policy.go). */
const MIN_RELAY_GRAINS_PER_VB = 1n;

const unavailable = () =>
  new AppError(503, 'api_error', 'The Pearl node is not available right now.', {
    code: 'chain_unavailable',
  });

export function walletRoutes(app: FastifyInstance, deps: WalletDeps): void {
  const { db, network } = deps;

  async function limit(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const r = await consume(deps.redis, [
      { key: `wallet:${req.ip}`, perMinute: deps.ratePerMinute },
    ]);
    if (!r.allowed) {
      void reply.header('retry-after', String(Math.max(1, Math.ceil(r.retryAfterMs / 1000))));
      throw new AppError(429, 'rate_limit_error', 'Too many wallet requests. Please slow down.', {
        code: 'rate_limit_exceeded',
      });
    }
  }
  const requireChain = (): PearlRpc => {
    if (!deps.rpc) throw unavailable();
    return deps.rpc;
  };
  const opts = { preHandler: [limit] };

  const addressesBody = z.object({
    addresses: z
      .array(z.string().max(120))
      .min(1, 'Provide at least one address')
      .max(MAX_ADDRESSES, `At most ${String(MAX_ADDRESSES)} addresses per request`),
  });
  function parseAddresses(body: unknown): string[] {
    const { addresses } = addressesBody.parse(body);
    const out = new Set<string>();
    for (const a of addresses) {
      // Same validation as the wallet itself (@nacre/wallet-core); the message names the
      // likely mistake and never echoes the address.
      const c = checkAddress(a, network);
      if (!c.ok) {
        throw new AppError(400, 'invalid_request_error', `Invalid address: ${c.message}`, {
          param: 'addresses',
          code: 'invalid_address',
        });
      }
      out.add(c.address);
    }
    return [...out];
  }

  async function indexedTip() {
    return db.chainBlock.findFirst({ orderBy: { height: 'desc' } });
  }

  app.get('/wallet/tip', opts, async () => {
    const rpc = requireChain();
    // Report what we have when a call fails; `synced` then stays false.
    const [tip, nodeHeight, peers] = await Promise.all([
      indexedTip(),
      rpc.call<number>('getblockcount').catch(() => null),
      rpc.call<PeerHeights[]>('getpeerinfo').catch(() => null),
    ]);
    const networkHeight = Array.isArray(peers) ? networkHeightFromPeers(peers) : null;
    const nodeSynced = nodeIsSynced(nodeHeight, networkHeight, network);
    const indexSynced = tip !== null && nodeHeight !== null && tip.height >= nodeHeight;
    return {
      network,
      height: tip?.height ?? null,
      hash: tip?.hash ?? null,
      time: tip?.time ?? null,
      nodeHeight,
      /** Median of the node's peers' heights; null if unknown. */
      networkHeight,
      /** The node has caught up with the network (not just the index with the node). */
      nodeSynced,
      /** Balances and history are complete: node caught up and index caught up. */
      synced: nodeSynced && indexSynced,
    };
  });

  app.post('/wallet/utxos', opts, async (req) => {
    requireChain();
    const addresses = parseAddresses(req.body);
    const [rows, tip] = await Promise.all([
      db.chainTxOut.findMany({
        // Unspent, including outputs already spent by a pending transaction? No: those are
        // excluded so the wallet never double-spends its own pending payment.
        where: { address: { in: addresses }, spentByTxid: null },
        orderBy: [{ height: { sort: 'asc', nulls: 'last' } }, { txid: 'asc' }, { vout: 'asc' }],
      }),
      indexedTip(),
    ]);
    const tipHeight = tip?.height ?? -1;
    return {
      tipHeight: tip?.height ?? null,
      utxos: rows.map((o) => {
        const confirmations = o.height === null ? 0 : tipHeight - o.height + 1;
        return {
          txid: o.txid,
          vout: o.vout,
          address: o.address,
          valueGrains: o.valueGrains.toString(),
          scriptHex: o.scriptHex,
          height: o.height,
          confirmations,
          coinbase: o.coinbase,
          // Coinbase outputs can't be spent until they are 100 blocks deep.
          spendable: !o.coinbase || confirmations >= COINBASE_MATURITY,
        };
      }),
    };
  });

  /**
   * Which of these addresses have ever received coins (confirmed or pending). Wallets use it
   * for BIP-44 gap scanning: find the next unused address without asking per address.
   */
  app.post('/wallet/used-addresses', opts, async (req) => {
    requireChain();
    const addresses = parseAddresses(req.body);
    const rows = await db.chainTxOut.findMany({
      where: { address: { in: addresses } },
      distinct: ['address'],
      select: { address: true },
    });
    const used = new Set(rows.map((r) => r.address));
    return { used: addresses.filter((a) => used.has(a)) };
  });

  app.post('/wallet/history', opts, async (req) => {
    requireChain();
    const addresses = parseAddresses(req.body);
    const { limit: take } = z
      .object({ limit: z.number().int().min(1).max(500).default(100) })
      .parse({ limit: (req.body as { limit?: unknown } | null)?.limit ?? 100 });
    const rows = await db.$queryRaw<
      {
        txid: string;
        height: number | null;
        received: bigint;
        sent: bigint;
        time: Date | null;
      }[]
    >`
      WITH mine AS (
        SELECT * FROM chain_txouts WHERE address = ANY(${addresses}::text[])
      ), recv AS (
        SELECT txid, height, sum(value_grains)::bigint AS received FROM mine GROUP BY txid, height
      ), sent AS (
        SELECT spent_by_txid AS txid, spent_height AS height, sum(value_grains)::bigint AS sent
        FROM mine WHERE spent_by_txid IS NOT NULL GROUP BY spent_by_txid, spent_height
      )
      SELECT coalesce(r.txid, s.txid) AS txid,
             coalesce(r.height, s.height) AS height,
             coalesce(r.received, 0)::bigint AS received,
             coalesce(s.sent, 0)::bigint AS sent,
             b.time
      FROM recv r FULL OUTER JOIN sent s ON r.txid = s.txid
      LEFT JOIN chain_blocks b ON b.height = coalesce(r.height, s.height)
      ORDER BY coalesce(r.height, s.height) DESC NULLS FIRST, 1
      LIMIT ${take}`;
    const tip = await indexedTip();
    return {
      tipHeight: tip?.height ?? null,
      transactions: rows.map((r) => ({
        txid: r.txid,
        height: r.height,
        time: r.time,
        confirmations: r.height === null || !tip ? 0 : tip.height - r.height + 1,
        receivedGrains: r.received.toString(),
        sentGrains: r.sent.toString(),
        // Net effect on these addresses (an outgoing payment's net includes its fee).
        netGrains: (r.received - r.sent).toString(),
      })),
    };
  });

  app.get('/wallet/fee-estimate', opts, async () => {
    const rpc = requireChain();
    // estimatefee <blocks> returns PRL/kB as an exact decimal, or -1 without enough data.
    const estimate = async (blocks: number): Promise<bigint> => {
      try {
        const v = await rpc.call<string | number>('estimatefee', [blocks]);
        if (typeof v === 'number' && v < 0) return MIN_RELAY_GRAINS_PER_VB;
        const perKb = prlToGrains(v);
        const perVb = (perKb + 999n) / 1000n;
        return perVb > MIN_RELAY_GRAINS_PER_VB ? perVb : MIN_RELAY_GRAINS_PER_VB;
      } catch (e) {
        if (e instanceof PearlRpcError && !e.isTransport) return MIN_RELAY_GRAINS_PER_VB;
        throw unavailable();
      }
    };
    const [fast, normal, slow] = await Promise.all([estimate(2), estimate(6), estimate(24)]);
    return {
      unit: 'grains/vB',
      fast: fast.toString(),
      normal: normal.toString(),
      slow: slow.toString(),
      minRelay: MIN_RELAY_GRAINS_PER_VB.toString(),
    };
  });

  app.post('/wallet/broadcast', { ...opts, bodyLimit: MAX_TX_HEX + 1_024 }, async (req) => {
    const rpc = requireChain();
    const { rawTxHex } = z
      .object({
        rawTxHex: z
          .string()
          .trim()
          .max(MAX_TX_HEX, 'Transaction too large')
          .regex(/^(?:[0-9a-fA-F]{2})+$/, 'rawTxHex must be hex'),
      })
      .strict()
      .parse(req.body);
    const hex = rawTxHex.toLowerCase();
    let result;
    try {
      result = await broadcastTx(rpc, hex);
    } catch {
      throw unavailable();
    }
    if (!result.ok) {
      throw new AppError(
        400,
        'invalid_request_error',
        result.code === 'invalid_transaction'
          ? result.reason
          : `Transaction rejected by the network: ${result.reason}`,
        { code: result.code },
      );
    }
    req.log.info({ txid: result.txid }, 'wallet broadcast');
    return { txid: result.txid };
  });
}
