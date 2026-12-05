import type { CanonicalError } from './types.js';
import { UpstreamError } from './types.js';

/** Why we aborted an upstream call ourselves. */
export type AbortReason =
  'first_token_timeout' | 'idle_timeout' | 'total_timeout' | 'client_closed';

export class AbortedByUs extends Error {
  override readonly name = 'AbortedByUs';
  constructor(readonly reason: AbortReason) {
    super(reason);
  }
}

// Anything that looks like a credential is removed from upstream messages before they
// can reach a client (e.g. "Incorrect API key provided: sk-abc…").
const SECRET_RE =
  /\b(sk|nk|rk|pk|sb|or|tg)[-_][A-Za-z0-9_-]{6,}|\bBearer\s+\S+|\b[A-Za-z0-9_-]{32,}\b/g;

export function scrub(message: string): string {
  return message.replace(SECRET_RE, '[redacted]').slice(0, 500);
}

const err = (e: Omit<CanonicalError, 'param'> & { param?: string | null }): CanonicalError => ({
  param: null,
  ...e,
});

/** Map an upstream HTTP error (status + parsed body) to the canonical error. */
export function fromHttpStatus(status: number, body: unknown): CanonicalError {
  const upstream = extractMessage(body);
  if (status === 400 || status === 422) {
    return err({
      status: 400,
      type: 'invalid_request_error',
      message: upstream ? scrub(upstream) : 'The upstream provider rejected the request.',
      code: 'upstream_bad_request',
      param: extractParam(body),
      retryable: false,
    });
  }
  if (status === 413) {
    return err({
      status: 400,
      type: 'invalid_request_error',
      message: 'The request is too large for the upstream provider.',
      code: 'request_too_large',
      retryable: false,
    });
  }
  if (status === 401 || status === 403) {
    // Our credential problem, not the caller's; never echo the upstream message (it can
    // contain parts of the key). Another provider may still work.
    return err({
      status: 502,
      type: 'upstream_error',
      message: 'Upstream provider authentication failed.',
      code: 'upstream_auth_failed',
      retryable: true,
    });
  }
  if (status === 402) {
    // The provider account behind the key (ours, or the customer's own BYOK key) can't pay
    // for this request. Not the caller's request at fault, and another provider may serve
    // it. Upstream wording can include the account's balance, so it is not echoed.
    // OpenRouter checks credit against max_tokens before running, hence the hint.
    return err({
      status: 502,
      type: 'upstream_error',
      message:
        'The upstream provider account does not have enough credit for this request. A lower max_tokens may fit.',
      code: 'upstream_insufficient_credit',
      retryable: true,
    });
  }
  if (status === 404) {
    return err({
      status: 502,
      type: 'upstream_error',
      message: 'The upstream provider does not serve this model right now.',
      code: 'upstream_model_unavailable',
      retryable: true,
    });
  }
  if (status === 429) {
    return err({
      status: 429,
      type: 'rate_limit_error',
      message: 'Upstream provider is rate limiting requests. Please retry shortly.',
      code: 'upstream_rate_limited',
      retryable: true,
    });
  }
  if (status === 408 || status === 409 || status === 425 || status >= 500) {
    return err({
      status: 502,
      type: 'upstream_error',
      message: `Upstream provider error (${status}).`,
      code: 'upstream_error',
      retryable: true,
    });
  }
  return err({
    status: 502,
    type: 'upstream_error',
    message: `Unexpected upstream response (${status}).`,
    code: 'upstream_error',
    retryable: false,
  });
}

export function badResponse(detail: string): UpstreamError {
  return new UpstreamError(
    err({
      status: 502,
      type: 'upstream_error',
      message: `Upstream provider returned an invalid response (${detail}).`,
      code: 'upstream_bad_response',
      retryable: true,
    }),
  );
}

/** Map anything thrown while calling upstream to the canonical error. */
export function mapUnknownError(e: unknown): CanonicalError {
  if (e instanceof UpstreamError) return e.error;
  if (e instanceof AbortedByUs) {
    if (e.reason === 'client_closed') {
      return err({
        status: 499,
        type: 'api_error',
        message: 'Client closed the request.',
        code: 'client_closed',
        retryable: false,
      });
    }
    return err({
      status: 504,
      type: 'upstream_error',
      message: 'Upstream provider timed out.',
      code: 'upstream_timeout',
      retryable: true,
    });
  }
  return err({
    status: 502,
    type: 'upstream_error',
    message: 'Could not reach the upstream provider.',
    code: 'upstream_unreachable',
    retryable: true,
  });
}

function extractMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const e = (body as { error?: unknown }).error;
  if (typeof e === 'string') return e;
  if (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { message?: unknown }).message === 'string'
  ) {
    return (e as { message: string }).message;
  }
  return null;
}

function extractParam(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const e = (body as { error?: unknown }).error;
  if (typeof e === 'object' && e !== null) {
    const p = (e as { param?: unknown }).param;
    if (typeof p === 'string') return p;
  }
  return null;
}
