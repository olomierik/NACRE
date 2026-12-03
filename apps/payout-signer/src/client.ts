import type { SignerReport } from '@nacre/shared';

/** What GET /wallet/utxos returns per output (apps/api/src/modules/wallet/routes.ts). */
export interface ApiUtxo {
  txid: string;
  vout: number;
  address: string;
  valueGrains: string;
  scriptHex: string;
  spendable: boolean;
}

export interface NextBatch {
  batchId: string;
  payload: string;
  signature: string;
}

export interface ApiClient {
  nextBatch(): Promise<NextBatch | null>;
  report(batchId: string, report: SignerReport): Promise<{ status: string; txid: string | null }>;
  utxos(addresses: string[]): Promise<ApiUtxo[]>;
  /** grains/vB for confirmation in about 6 blocks. */
  feeRate(): Promise<bigint>;
}

/** An API call that failed; `retryable` is false for 4xx answers. */
export class ApiCallError extends Error {
  override readonly name = 'ApiCallError';
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface ClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  retries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The signer's only connection: outbound HTTPS to the API. Every call has a timeout and is
 * retried with backoff on network errors and 5xx (all of them are safe to repeat: the
 * report endpoint is idempotent for the same transaction).
 */
export function createApiClient(opts: ClientOptions): ApiClient {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const retries = opts.retries ?? 2;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const base = opts.baseUrl.replace(/\/$/, '');

  async function once(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          ...(path.startsWith('/internal/') ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (e) {
      throw new ApiCallError(`${method} ${path} failed: ${(e as Error).message}`, null, true);
    }
    if (res.status >= 400) {
      const text = (await res.text()).slice(0, 300);
      throw new ApiCallError(
        `${method} ${path} answered ${String(res.status)}: ${text}`,
        res.status,
        res.status >= 500 || res.status === 429,
      );
    }
    return res;
  }

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    for (let i = 0; ; i++) {
      try {
        return await once(method, path, body);
      } catch (e) {
        if (!(e instanceof ApiCallError) || !e.retryable || i >= retries) throw e;
        await sleep(500 * 2 ** i);
      }
    }
  }

  return {
    async nextBatch() {
      const res = await call('GET', '/internal/payouts/next');
      if (res.status === 204) return null;
      return ((await res.json()) as { data: NextBatch }).data;
    },
    async report(batchId, report) {
      const res = await call(
        'POST',
        `/internal/payouts/batches/${encodeURIComponent(batchId)}/report`,
        report,
      );
      return ((await res.json()) as { data: { status: string; txid: string | null } }).data;
    },
    async utxos(addresses) {
      const res = await call('POST', '/wallet/utxos', { addresses });
      return ((await res.json()) as { utxos: ApiUtxo[] }).utxos;
    },
    async feeRate() {
      const res = await call('GET', '/wallet/fee-estimate');
      return BigInt(((await res.json()) as { normal: string }).normal);
    },
  };
}
