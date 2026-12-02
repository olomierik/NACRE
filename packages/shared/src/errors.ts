import { z } from 'zod';

/**
 * OpenAI-compatible error body. Every Nacre HTTP error (inference and dashboard API)
 * uses this shape so OpenAI SDKs surface errors correctly.
 * Reference: https://platform.openai.com/docs/guides/error-codes
 */
export const apiErrorTypeSchema = z.enum([
  'invalid_request_error',
  'authentication_error',
  'permission_error',
  'not_found_error',
  'rate_limit_error',
  'insufficient_quota',
  'api_error',
  'upstream_error',
]);
export type ApiErrorType = z.infer<typeof apiErrorTypeSchema>;

export const apiErrorBodySchema = z.object({
  error: z.object({
    message: z.string(),
    type: apiErrorTypeSchema,
    param: z.string().nullable(),
    code: z.string().nullable(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;

export function apiErrorBody(
  type: ApiErrorType,
  message: string,
  opts: { param?: string | null; code?: string | null } = {},
): ApiErrorBody {
  return {
    error: { message, type, param: opts.param ?? null, code: opts.code ?? null },
  };
}
