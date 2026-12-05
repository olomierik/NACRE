import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RpcTx } from '../src/chain/indexer.js';

/**
 * In-memory stand-in for pearld's JSON-RPC (method names, params and result shapes as in
 * pearl-research-labs/pearl@88b0d21 node/rpcserver.go). Amounts are written as exact
 * 8-decimal JSON numbers, like node/rpc_amount.go.
 */
export interface FakeOut {
  address: string | null;
  grains: bigint;
}
export interface FakeTxSpec {
  inputs: { txid: string; vout: number }[];
  outputs: FakeOut[];
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const amount = (g: bigint) =>
  `${(g / 100_000_000n).toString()}.${(g % 100_000_000n).toString().padStart(8, '0')}`;

export function makeTx(spec: FakeTxSpec, salt = ''): RpcTx & { raw: FakeTxSpec } {
  const txid = hash(
    JSON.stringify(spec, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)) + salt,
  );
  return {
    txid,
    raw: spec,
    vin: spec.inputs.length
      ? spec.inputs.map((i) => ({ txid: i.txid, vout: i.vout }))
      : [{ coinbase: hash(`cb${salt}`).slice(0, 16) }],
    vout: spec.outputs.map((o, n) => ({
      value: amount(o.grains),
      n,
      scriptPubKey: {
        hex: `5120${hash(o.address ?? 'opreturn')}`,
        type: o.address ? 'witness_v1_taproot' : 'nulldata',
        ...(o.address ? { address: o.address } : {}),
      },
    })),
  };
}

interface Block {
  hash: string;
  height: number;
  prev: string;
  time: number;
  txs: ReturnType<typeof makeTx>[];
}

export interface FakePearld {
  url: string;
  blocks: Block[];
  mempool: ReturnType<typeof makeTx>[];
  broadcasts: string[];
  /** Next sendrawtransaction / testmempoolaccept answer. */
  reject: { code: number; message: string } | null;
  /** Methods answered with HTTP 503 (a transport error), to simulate an unreachable node. */
  unreachable: Set<string>;
  feeRate: string;
  /** What getpeerinfo reports (pearld's startingheight / currentheight). */
  peers: { startingheight: number; currentheight?: number }[];
  mine(txs?: ReturnType<typeof makeTx>[], salt?: string): Block;
  /** Drop the last `n` blocks (their txs return to nowhere) — for reorg tests. */
  rewind(n: number): void;
  close(): Promise<void>;
}

/** Writes JSON with bigint-free amounts as raw decimal literals (not strings). */
function encode(value: unknown): string {
  return JSON.stringify(value).replace(/"__num__([-\d.]+)"/g, '$1');
}

export async function startFakePearld(): Promise<FakePearld> {
  const state: Omit<FakePearld, 'url' | 'close'> = {
    blocks: [],
    mempool: [],
    broadcasts: [],
    reject: null,
    unreachable: new Set(),
    feeRate: '0.00002000',
    peers: [],
    mine(txs = [], salt = '') {
      const height = state.blocks.length;
      const prev = state.blocks.at(-1)?.hash ?? '0'.repeat(64);
      const coinbase = makeTx(
        { inputs: [], outputs: [{ address: 'rprl1pminer', grains: 5_000_000_000n }] },
        `${String(height)}${salt}`,
      );
      const included = [coinbase, ...txs];
      const block: Block = {
        hash: hash(`${prev}${String(height)}${salt}${included.map((t) => t.txid).join()}`),
        height,
        prev,
        time: 1_764_700_000 + height * 60,
        txs: included,
      };
      state.blocks.push(block);
      const ids = new Set(txs.map((t) => t.txid));
      state.mempool = state.mempool.filter((t) => !ids.has(t.txid));
      return block;
    },
    rewind(n) {
      state.blocks.splice(state.blocks.length - n, n);
    },
  };

  const txJson = (t: ReturnType<typeof makeTx>) => ({
    txid: t.txid,
    vin: t.vin,
    vout: t.vout.map((o) => ({ ...o, value: `__num__${String(o.value)}` })),
  });
  const err = (code: number, message: string) => ({ result: null, error: { code, message } });

  const handle = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case 'getblockcount':
        return { result: state.blocks.length - 1, error: null };
      case 'getblockhash': {
        const b = state.blocks[params[0] as number];
        return b ? { result: b.hash, error: null } : err(-1, 'Block number out of range');
      }
      case 'getblock': {
        const b = state.blocks.find((x) => x.hash === params[0]);
        if (!b) return err(-5, 'Block not found');
        return {
          result: {
            hash: b.hash,
            height: b.height,
            ...(b.height > 0 ? { previousblockhash: b.prev } : {}),
            time: b.time,
            tx: b.txs.map((t) => t.txid),
            rawtx: b.txs.map(txJson),
          },
          error: null,
        };
      }
      case 'getrawmempool':
        return { result: state.mempool.map((t) => t.txid), error: null };
      case 'getrawtransaction': {
        const t = [...state.mempool, ...state.blocks.flatMap((b) => b.txs)].find(
          (x) => x.txid === params[0],
        );
        if (t) return { result: txJson(t), error: null };
        // Accepted broadcasts are "in the mempool" too.
        return state.broadcasts.some((raw) => hash(raw) === params[0])
          ? { result: '00', error: null }
          : err(-5, 'No information available about transaction');
      }
      case 'estimatefee':
        return { result: `__num__${state.feeRate}`, error: null };
      case 'testmempoolaccept': {
        const raw = (params[0] as string[])[0] ?? '';
        const rejection = state.broadcasts.includes(raw)
          ? `already have transaction in mempool ${hash(raw)}`
          : state.reject?.message;
        return {
          result: [
            rejection !== undefined
              ? { txid: hash(raw), allowed: false, 'reject-reason': rejection }
              : {
                  txid: hash(raw),
                  allowed: true,
                  vsize: raw.length / 2,
                  fees: { base: '__num__0.00000300' },
                },
          ],
          error: null,
        };
      }
      case 'sendrawtransaction': {
        if (state.reject) return err(state.reject.code, state.reject.message);
        const raw = params[0] as string;
        state.broadcasts.push(raw);
        return { result: hash(raw), error: null };
      }
      case 'getpeerinfo':
        return { result: state.peers, error: null };
      case 'getblockchaininfo':
        return { result: { chain: 'regtest', blocks: state.blocks.length - 1 }, error: null };
      default:
        return err(-32601, `Method not found: ${method}`);
    }
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const { method, params, id } = JSON.parse(Buffer.concat(chunks).toString()) as {
        method: string;
        params: unknown[];
        id: number;
      };
      if (state.unreachable.has(method)) {
        res.writeHead(503).end('unavailable');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(encode({ ...(handle(method, params) as object), id }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const extra = {
    url,
    close: () =>
      new Promise<void>((r) => {
        server.close(() => {
          r();
        });
      }),
  };
  return Object.assign<Omit<FakePearld, 'url' | 'close'>, typeof extra>(state, extra);
}
