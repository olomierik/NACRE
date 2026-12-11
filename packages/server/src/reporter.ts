/**
 * Ships seller-side payment events to the AetherPay API in the background.
 * Never blocks or fails a request: bounded queue, batched POSTs, retry with backoff.
 */
import { noopLogger, type Logger, type SellerEvent } from '@aetherpay/core';

export interface ReporterOptions {
  apiUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
  logger?: Logger;
  flushIntervalMs?: number;
  maxBatch?: number;
  maxQueue?: number;
}

export class EventReporter {
  private queue: SellerEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight: Promise<void> | undefined;
  private failures = 0;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly log: Logger;
  private readonly flushIntervalMs: number;
  private readonly maxBatch: number;
  private readonly maxQueue: number;

  constructor(private readonly opts: ReporterOptions) {
    this.url = `${opts.apiUrl.replace(/\/+$/, '')}/v1/events`;
    this.fetchImpl = opts.fetch ?? fetch;
    this.log = opts.logger ?? noopLogger;
    this.flushIntervalMs = opts.flushIntervalMs ?? 2_000;
    this.maxBatch = opts.maxBatch ?? 50;
    this.maxQueue = opts.maxQueue ?? 5_000;
  }

  push(event: SellerEvent): void {
    if (this.queue.length >= this.maxQueue) {
      this.queue.shift();
      this.log.warn('AetherPay event queue full; dropping oldest event');
    }
    this.queue.push(event);
    if (this.queue.length >= this.maxBatch) void this.flush();
    else this.schedule(this.flushIntervalMs);
  }

  /** Sends everything queued. Safe to call on shutdown. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    while (this.inflight) await this.inflight;
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0, this.maxBatch);
    this.inflight = this.send(batch).finally(() => {
      this.inflight = undefined;
    });
    await this.inflight;
    if (this.queue.length > 0 && this.failures === 0) await this.flush();
  }

  get pending(): number {
    return this.queue.length;
  }

  private async send(batch: SellerEvent[]): Promise<void> {
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) {
        // 4xx: the batch itself is bad (or the key is revoked). Retrying will not help.
        this.log.error('AetherPay rejected events', { status: res.status });
      }
      this.failures = 0;
    } catch (err) {
      this.failures += 1;
      this.queue.unshift(...batch.slice(0, Math.max(0, this.maxQueue - this.queue.length)));
      const delay = Math.min(60_000, 1_000 * 2 ** Math.min(this.failures, 6));
      this.log.warn('AetherPay event delivery failed; will retry', {
        error: (err as Error).message,
        delay,
      });
      this.schedule(delay);
    }
  }

  private schedule(ms: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, ms);
    // Do not keep the process alive just to report analytics (Node only).
    const t = this.timer as { unref?: () => void };
    t.unref?.();
  }
}
