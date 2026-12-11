/** Base error for AetherPay SDKs. `code` is stable and safe to branch on. */
export class AetherPayError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AetherPayError';
    this.code = code;
    this.details = details;
  }
}

/** Thrown by the agent SDK when a policy (local or server-side) refuses a payment. */
export class PolicyDeniedError extends AetherPayError {
  readonly source: 'local' | 'server';

  constructor(source: 'local' | 'server', code: string, message: string) {
    super(code, message, { source });
    this.name = 'PolicyDeniedError';
    this.source = source;
  }
}

/** Minimal structured logger; SDKs default to a no-op so they never print secrets by accident. */
export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
