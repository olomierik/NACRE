import * as Sentry from '@sentry/node';

/**
 * Report an unexpected server error. Only the error and the request id are sent (the request
 * itself never is), and the event is scrubbed again in beforeSend. No-op without SENTRY_DSN.
 */
export function reportError(err: unknown, requestId: string): void {
  if (!Sentry.isInitialized()) return;
  Sentry.captureException(err, { tags: { request_id: requestId } });
}
