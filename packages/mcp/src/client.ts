/**
 * Minimal AetherPay agent API client: timeouts on every call, retries with backoff for
 * reads and for writes that carry an idempotency key (the API answers a retried key with
 * the original result, so a retry never places a second order).
 */
import { randomUUID } from 'node:crypto';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ClientOptions {
  baseUrl: string;
  /** Agent API key (ap_ak_…), or '' for the public tools only. Sent only to `baseUrl`, never logged. */
  apiKey: string;
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
}

export class AetherPayClient {
  private readonly base: string;

  constructor(private readonly opts: ClientOptions) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  /** POST with an idempotency key added to the body, so retries are safe. */
  post<T = unknown>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', path, { idempotencyKey: randomUUID(), ...body });
  }

  /** POST that changes nothing (previews): safe to retry without a key. */
  postReadOnly<T = unknown>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const f = this.opts.fetchImpl ?? fetch;
    const attempts = (this.opts.retries ?? 2) + 1;
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await f(`${this.base}${path}`, {
          method,
          headers: {
            // No key: only public endpoints (guarantees, payouts, the service directory).
            ...(this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
        });
        const json = (await res.json().catch(() => ({}))) as {
          error?: { code?: string; message?: string };
        };
        if (res.ok) return json as T;
        const err = new ApiError(
          res.status,
          json.error?.code ?? 'ERROR',
          json.error?.message ?? `HTTP ${String(res.status)}`,
        );
        // 4xx will not change on retry; 5xx and 429 might.
        if (res.status < 500 && res.status !== 429) throw err;
        last = err;
      } catch (err) {
        if (err instanceof ApiError && err.status < 500 && err.status !== 429) throw err;
        last = err;
      }
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 300 * 2 ** i));
    }
    throw last instanceof Error ? last : new Error('Request failed');
  }
}
