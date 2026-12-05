import { AbortedByUs, type AbortReason } from './errors.js';

/**
 * One AbortController per upstream call, with a re-armable timer and the caller's
 * signal linked in. `reason()` tells whether *we* aborted (timeout / client closed).
 */
export class CallController {
  readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private why: AbortReason | null = null;
  private readonly onParentAbort = () => {
    this.abort('client_closed');
  };

  constructor(private readonly parent?: AbortSignal) {
    if (parent?.aborted) this.abort('client_closed');
    else parent?.addEventListener('abort', this.onParentAbort, { once: true });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  arm(ms: number, reason: AbortReason): void {
    this.disarm();
    this.timer = setTimeout(() => {
      this.abort(reason);
    }, ms);
  }

  disarm(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  abort(reason: AbortReason): void {
    if (this.why === null) this.why = reason;
    this.controller.abort(new AbortedByUs(reason));
  }

  /** Translate an error thrown by fetch/reads into AbortedByUs when we caused it. */
  translate(e: unknown): unknown {
    return this.why !== null ? new AbortedByUs(this.why) : e;
  }

  dispose(): void {
    this.disarm();
    this.parent?.removeEventListener('abort', this.onParentAbort);
  }
}
