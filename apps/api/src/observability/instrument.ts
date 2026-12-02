/**
 * Observability bootstrap, loaded before the app: `node --import ./dist/observability/instrument.js
 * dist/server.js`. Both parts are opt-in and do nothing unless configured:
 *
 * - OpenTelemetry traces when OTEL_EXPORTER_OTLP_ENDPOINT is set (standard OTEL_* env vars;
 *   OTLP over http/protobuf by default). Incoming HTTP requests and outgoing provider calls
 *   (fetch/undici) are traced. Spans carry URLs and status codes, never headers or bodies;
 *   provider keys are always sent in headers, never in URLs.
 * - Sentry error reporting when SENTRY_DSN is set. Started WITHOUT default integrations (its
 *   AI-SDK integrations could capture prompts), with no tracing, no breadcrumbs, every
 *   `dataCollection` category off (Sentry 11 collects headers/bodies/user info by default),
 *   and every event scrubbed (./scrub.ts).
 *
 * Package docs read from the installed versions: @opentelemetry/sdk-node 0.301.2 README,
 * @opentelemetry/instrumentation-http 0.301.2, @opentelemetry/instrumentation-undici 0.35.1,
 * @sentry/node 11.22.0 (NodeOptions.enableOpenTelemetrySetup defaults to false, so it does not
 * register a competing tracer provider).
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { NodeSDK } from '@opentelemetry/sdk-node';
import * as Sentry from '@sentry/node';
import { scrubEvent } from './scrub.js';

const envFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const QUIET_PATHS = /^\/health(\/|$)/;

let sdk: NodeSDK | null = null;

/** Flush and stop exporters (used on shutdown and by tests). */
export async function shutdownObservability(): Promise<void> {
  await Promise.all([sdk?.shutdown(), Sentry.isInitialized() ? Sentry.close(2000) : undefined]);
}

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? 'nacre-api',
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => QUIET_PATHS.test(req.url ?? ''),
      }),
      new UndiciInstrumentation(),
    ],
  });
  sdk.start();
  const stop = () => {
    void sdk?.shutdown();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

if (process.env.SENTRY_DSN) {
  Sentry.initWithoutDefaultIntegrations({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development',
    integrations: [
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
      Sentry.functionToStringIntegration(),
    ],
    // Collect nothing about requests or users; prompts and keys must never reach Sentry.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    maxBreadcrumbs: 0,
    beforeSend: (event) => scrubEvent(event),
  });
}
