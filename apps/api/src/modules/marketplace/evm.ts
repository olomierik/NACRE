import type { ChainBlock, ChainReceipt, ChainTx } from './fee.js';

/**
 * Minimal read-only Ethereum JSON-RPC client for Robinhood Chain (M19): only the calls the
 * listing-fee check needs. Standard Ethereum JSON-RPC methods, which Arbitrum Nitro chains
 * serve unchanged (https://docs.robinhood.com/chain/connecting lists the RPC endpoints).
 * The RPC URL may carry a provider key (e.g. Alchemy), so it is never logged or put in
 * errors.
 */
export interface EvmReader {
  chainId(): Promise<number>;
  transaction(hash: string): Promise<ChainTx | null>;
  receipt(hash: string): Promise<ChainReceipt | null>;
  blockByHash(hash: string): Promise<ChainBlock | null>;
}

export class EvmRpcError extends Error {
  override readonly name = 'EvmRpcError';
}

export interface EvmOptions {
  url: string;
  timeoutMs?: number;
  attempts?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function createEvmReader(opts: EvmOptions): EvmReader {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  let nextId = 1;

  async function once<T>(method: string, params: unknown[]): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(opts.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new EvmRpcError(`${method}: request failed (${e instanceof Error ? e.name : 'error'})`);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new EvmRpcError(`${method}: HTTP ${String(res.status)}`);
    }
    const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
    if (body.error) {
      throw new EvmRpcError(`${method}: RPC error ${String(body.error.code ?? '')}`.trim());
    }
    return body.result as T;
  }

  // All calls are reads, so retrying them is always safe.
  async function call<T>(method: string, params: unknown[]): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await once<T>(method, params);
      } catch (e) {
        if (attempt >= attempts) throw e;
        await sleep(300 * 2 ** (attempt - 1));
      }
    }
  }

  return {
    async chainId() {
      return Number(BigInt(await call<string>('eth_chainId', [])));
    },
    transaction: (hash) => call<ChainTx | null>('eth_getTransactionByHash', [hash]),
    receipt: (hash) => call<ChainReceipt | null>('eth_getTransactionReceipt', [hash]),
    blockByHash: (hash) => call<ChainBlock | null>('eth_getBlockByHash', [hash, false]),
  };
}

/**
 * ETH/USD spot price in integer micro-dollars per ETH, from Coinbase's keyless spot price
 * (`GET https://api.coinbase.com/v2/prices/ETH-USD/spot` → `data.amount`,
 * https://docs.cdp.coinbase.com/coinbase-app/track-apis/prices), falling back to Kraken's
 * public ticker (`GET https://api.kraken.com/0/public/Ticker?pair=ETHUSD` → last trade
 * `result.<pair>.c[0]`, https://docs.kraken.com/api/docs/rest-api/get-ticker-information).
 */
export type EthPrice = () => Promise<bigint>;

export function createEthPrice(
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
  parse: (s: string) => bigint | null,
): EthPrice {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  async function json(url: string): Promise<unknown> {
    const res = await doFetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'erica-cfo-labs-api/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${String(res.status)}`);
    }
    return res.json();
  }
  async function coinbase(): Promise<bigint | null> {
    const body = (await json('https://api.coinbase.com/v2/prices/ETH-USD/spot')) as {
      data?: { amount?: unknown; currency?: unknown };
    };
    const amount = body.data?.amount;
    return body.data?.currency === 'USD' && typeof amount === 'string' ? parse(amount) : null;
  }
  async function kraken(): Promise<bigint | null> {
    const body = (await json('https://api.kraken.com/0/public/Ticker?pair=ETHUSD')) as {
      error?: unknown[];
      result?: Record<string, { c?: unknown[] }>;
    };
    if (body.error?.length) return null;
    const pair = Object.values(body.result ?? {})[0];
    const last = pair?.c?.[0];
    return typeof last === 'string' ? parse(last) : null;
  }
  return async () => {
    for (const source of [coinbase, kraken]) {
      try {
        const price = await source();
        if (price !== null) return price;
      } catch {
        // Try the next source.
      }
    }
    throw new Error('No ETH/USD price is available right now.');
  };
}
