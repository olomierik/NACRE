/**
 * Client for the public /wallet API. Requests carry NO Authorization header and no cookies:
 * the wallet is non-custodial and the server has no reason to tie wallet addresses to a
 * Nacre login. Only public data crosses: addresses, amounts and signed transactions.
 */
export interface ChainUtxo {
  txid: string;
  vout: number;
  address: string;
  valueGrains: string;
  scriptHex: string;
  height: number | null;
  confirmations: number;
  coinbase: boolean;
  spendable: boolean;
}

export interface ChainTx {
  txid: string;
  height: number | null;
  time: string | null;
  confirmations: number;
  receivedGrains: string;
  sentGrains: string;
  netGrains: string;
}

export interface FeeEstimate {
  unit: 'grains/vB';
  fast: string;
  normal: string;
  slow: string;
  minRelay: string;
}

export interface ChainTip {
  network: string;
  height: number | null;
  /** Balances and history are complete: the node and the index have both caught up. */
  synced: boolean;
  /** The network's height as the node's peers report it (median); null if unknown. */
  networkHeight?: number | null;
  /** The node has caught up with the network. Absent from older API versions. */
  nodeSynced?: boolean;
}

export type WalletFetch = <T>(path: string, body?: unknown) => Promise<T>;

/** An error answer from the wallet API (OpenAI-style error shape), or a network failure. */
export class WalletApiError extends Error {
  override readonly name = 'WalletApiError';
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

export interface WalletFetchOptions {
  /** Base URL of the Nacre API, without a trailing slash. */
  baseUrl: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

/**
 * A WalletFetch for any platform. Uses an AbortController timer rather than
 * AbortSignal.timeout, which React Native does not provide everywhere.
 */
export function createWalletFetch(opts: WalletFetchOptions): WalletFetch {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  return async <T>(path: string, body?: unknown): Promise<T> => {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort();
    }, timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? null : JSON.stringify(body),
        credentials: 'omit',
        signal: ac.signal,
      });
    } catch {
      throw new WalletApiError(
        ac.signal.aborted
          ? 'The Erica CFO Labs server took too long to answer.'
          : 'Could not reach the Erica CFO Labs server. Check your connection.',
        0,
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let message = `The Erica CFO Labs server answered with an error (${String(res.status)}).`;
      let code: string | null = null;
      try {
        const e = ((await res.json()) as { error?: { message?: unknown; code?: unknown } }).error;
        if (typeof e?.message === 'string') message = e.message;
        if (typeof e?.code === 'string') code = e.code;
      } catch {
        // not JSON: keep the generic message
      }
      throw new WalletApiError(message, res.status, code);
    }
    return (await res.json()) as T;
  };
}
