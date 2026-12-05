import { apiErrorBody } from '@nacre/shared';
import type { FastifyError, FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { ZodError } from 'zod';
import { AppError, errorTypeForStatus } from '../lib/errors.js';
import { reportError } from '../observability/report.js';

function isFastifyError(e: unknown): e is FastifyError {
  return e instanceof Error && 'code' in e && typeof (e as { code: unknown }).code === 'string';
}

/**
 * Renders every error in the OpenAI error shape. Only messages we know are safe are
 * returned; anything unexpected becomes a generic 500 and is logged server-side.
 */
export const errorHandlerPlugin = fp((app: FastifyInstance) => {
  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        req.log.error({ err }, 'request failed');
        reportError(err.cause ?? err, req.id);
      }
      return reply
        .status(err.statusCode)
        .send(apiErrorBody(err.type, err.message, { param: err.param, code: err.code }));
    }

    if (err instanceof ZodError) {
      const issue = err.issues[0];
      const param = issue && issue.path.length > 0 ? issue.path.join('.') : null;
      const message = issue ? issue.message : 'Invalid request';
      return reply.status(400).send(apiErrorBody('invalid_request_error', message, { param }));
    }

    if (isFastifyError(err) && err.validation) {
      return reply.status(400).send(apiErrorBody('invalid_request_error', err.message));
    }

    // Fastify's own 4xx errors (malformed JSON, body too large, bad content type…)
    // carry client-safe messages.
    if (isFastifyError(err) && err.statusCode !== undefined && err.statusCode < 500) {
      return reply
        .status(err.statusCode)
        .send(apiErrorBody(errorTypeForStatus(err.statusCode), err.message, { code: err.code }));
    }

    req.log.error({ err }, 'unhandled error');
    reportError(err, req.id);
    return reply.status(500).send(apiErrorBody('api_error', 'Internal server error'));
  });

  app.setNotFoundHandler((req, reply) => {
    return reply
      .status(404)
      .send(
        apiErrorBody(
          'not_found_error',
          `Invalid URL (${req.method} ${req.url.split('?')[0] ?? ''})`,
        ),
      );
  });
});
