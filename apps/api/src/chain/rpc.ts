import http from 'node:http';
import https from 'node:https';
import { parseRpcJson } from './amount.js';

/**
 * JSON-RPC client for pearld, the Pearl full node (a btcd fork; RPC methods and error
 * codes from pearl-research-labs/pearl@88b0d21 node/rpcserver.go and
 * node/btcjson/jsonrpcerr.go). pearld serves RPC over TLS with a self-signed certificate
 * by default (`rpc.cert`); pass that certificate as `ca` to pin it, or run the node with
 * `--notls` on a private network and use an http:// URL.
 *
 * Rule 8: every call has a timeout; read-only calls are retried with backoff; writes
 * (sendrawtransaction) are never retried blindly.
 */
export interface PearlRpcConfig {
  url: string;
  user: string;
  pass: string;
  /** PEM certificate of the node's RPC server (pins TLS to it). */
  ca?: string | undefined;
  timeoutMs?: number;
  retries?: number;
}

/** btcd RPC error codes we act on. */
export const RpcCode = {
  Misc: -1,
  InvalidAddressOrKey: -5, // also "block not found" / "no tx info"
  InvalidParameter: -8,
  Deserialization: -22,
  Verify: -25,
  VerifyRejected: -26,
  VerifyAlreadyInChain: -27,
} as const;

export class PearlRpcError extends Error {
  override readonly name = 'PearlRpcError';
  constructor(
    message: string,
    /** btcd error code, or null for transport errors (timeout, connection, HTTP). */
    readonly code: number | null,
    readonly method: string,
  ) {
    super(message);
  }
  get isTransport(): boolean {
    return this.code === null;
  }
}

/** Methods that only read, so retrying them is safe. */
const READ_ONLY = new Set([
  'getbestblock',
  'getbestblockhash',
  'getblock',
  'getblockcount',
  'getblockhash',
  'getblockheader',
  'getblockchaininfo',
  'getrawtransaction',
  'getrawmempool',
  'gettxout',
  'gettxspendingprevout',
  'estimatefee',
  'getmempoolinfo',
  'getnetworkinfo',
  'getinfo',
  'testmempoolaccept',
  'decoderawtransaction',
  'searchrawtransactions',
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type PearlRpc = ReturnType<typeof createPearlRpc>;

export function createPearlRpc(cfg: PearlRpcConfig) {
  const url = new URL(cfg.url);
  const isTls = url.protocol === 'https:';
  const agent = isTls
    ? new https.Agent({ keepAlive: true, maxSockets: 16, ...(cfg.ca ? { ca: cfg.ca } : {}) })
    : new http.Agent({ keepAlive: true, maxSockets: 16 });
  const auth = `Basic ${Buffer.from(`${cfg.user}:${cfg.pass}`).toString('base64')}`;
  const timeoutMs = cfg.timeoutMs ?? 15_000;
  const retries = cfg.retries ?? 2;
  let nextId = 1;

  function once<T>(method: string, params: unknown[]): Promise<T> {
    const body = JSON.stringify({ jsonrpc: '1.0', id: nextId++, method, params });
    return new Promise<T>((resolve, reject) => {
      const req = (isTls ? https : http).request(
        url,
        {
          method: 'POST',
          agent,
          headers: {
            authorization: auth,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: { result?: T; error?: { code: number; message: string } | null };
            try {
              // Keeps decimal amounts as exact strings (never floats); see amount.ts.
              parsed = parseRpcJson(text) as typeof parsed;
            } catch {
              // btcd answers 401 with plain text; never echo the body (could be HTML).
              reject(new PearlRpcError(`pearld HTTP ${String(res.statusCode)}`, null, method));
              return;
            }
            if (parsed.error) {
              reject(new PearlRpcError(parsed.error.message, parsed.error.code, method));
            } else {
              resolve(parsed.result as T);
            }
          });
          res.on('error', (e) => {
            reject(new PearlRpcError(e.message, null, method));
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error(`pearld ${method} timed out after ${String(timeoutMs)} ms`));
      });
      req.on('error', (e) => {
        reject(new PearlRpcError(e.message, null, method));
      });
      req.end(body);
    });
  }

  async function call<T>(method: string, params: unknown[] = []): Promise<T> {
    const attempts = READ_ONLY.has(method) ? retries + 1 : 1;
    for (let i = 0; ; i++) {
      try {
        return await once<T>(method, params);
      } catch (e) {
        const transport = e instanceof PearlRpcError && e.isTransport;
        if (!transport || i + 1 >= attempts) throw e;
        await sleep(200 * 2 ** i);
      }
    }
  }

  return {
    call,
    close(): void {
      agent.destroy();
    },
  };
}
