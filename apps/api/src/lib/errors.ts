import type { ApiErrorType } from '@nacre/shared';

/** An error that is safe to show to the client, rendered in the OpenAI error shape. */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly statusCode: number;
  readonly type: ApiErrorType;
  readonly param: string | null;
  readonly code: string | null;

  constructor(
    statusCode: number,
    type: ApiErrorType,
    message: string,
    opts: { param?: string | null; code?: string | null; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.statusCode = statusCode;
    this.type = type;
    this.param = opts.param ?? null;
    this.code = opts.code ?? null;
  }
}

export function errorTypeForStatus(status: number): ApiErrorType {
  if (status === 401) return 'authentication_error';
  if (status === 402) return 'insufficient_quota';
  if (status === 403) return 'permission_error';
  if (status === 404) return 'not_found_error';
  if (status === 429) return 'rate_limit_error';
  if (status >= 500) return 'api_error';
  return 'invalid_request_error';
}
