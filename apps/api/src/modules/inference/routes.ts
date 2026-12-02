import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  getAdapter,
  type CanonicalError,
  type ProviderAdapter,
  type UpstreamCtx,
} from '@nacre/providers';
import { newCircuit, selectProviders, type Candidate, type RouteError } from '@nacre/router';
import {
  apiErrorBody,
  chatCompletionRequestSchema,
  requiredCapabilities,
  type ChatCompletionChunk,
  type ChatCompletionRequest,
  type Usage,
} from '@nacre/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Env } from '../../config/env.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { tokenCostMicros } from '../../lib/money.js';
import type { RedisClient } from '../../lib/redis.js';
import { apiKeyGuard } from './api-key-auth.js';
import type { CatalogCache, LoadedCatalog } from './catalog.js';
import { credentialFor, resolveApiKey } from './credentials.js';
import { consume } from './rate-limit.js';
import type { StatsStore } from './stats-store.js';

/** ARCHITECTURE: retry on another provider before the first token, at most 2 retries. */
const MAX_ATTEMPTS = 3;
const IDLE_TIMEOUT_MS = 120_000;
const TOTAL_TIMEOUT_MS = 600_000;

export interface InferenceDeps {
  env: Env;
  db: Db;
  redis: RedisClient;
  catalog: CatalogCache;
  stats: StatsStore;
  masterKey: Buffer;
}

/** Anonymised, stable provider id for the x-nacre-provider header. */
export const anonProvider = (providerId: string) =>
  `p_${createHash('sha256').update(providerId).digest('hex').slice(0, 12)}`;

const CAPABILITY_TEXT = {
  supportsTools: { label: 'tool calling', param: 'tools' },
  supportsVision: { label: 'image inputs', param: 'messages' },
  supportsJsonMode: { label: 'JSON mode', param: 'response_format' },
} as const;

function routeError(e: RouteError): AppError {
  switch (e.kind) {
    case 'model_not_found':
      return new AppError(
        404,
        'not_found_error',
        `The model \`${e.model}\` does not exist or you do not have access to it.`,
        {
          code: 'model_not_found',
          param: 'model',
        },
      );
    case 'capability_unsupported': {
      const c = CAPABILITY_TEXT[e.capability];
      return new AppError(
        400,
        'invalid_request_error',
        `The model \`${e.model}\` does not support ${c.label}.`,
        {
          code: 'unsupported_capability',
          param: c.param,
        },
      );
    }
    case 'max_tokens_exceeded':
      return new AppError(
        400,
        'invalid_request_error',
        `max_tokens is too large: \`${e.model}\` supports at most ${e.limit} output tokens.`,
        { code: 'max_tokens_exceeded', param: 'max_tokens' },
      );
    case 'byok_required':
      return new AppError(
        403,
        'permission_error',
        `The model \`${e.model}\` is only available with your own provider key (bring your own key).`,
        { code: 'byok_required', param: 'model' },
      );
    case 'no_provider_available':
      return new AppError(
        503,
        'api_error',
        `No provider is currently available for \`${e.model}\`. Please retry shortly.`,
        {
          code: 'no_provider_available',
        },
      );
  }
}

const fromCanonical = (e: CanonicalError) =>
  new AppError(e.status, e.type, e.message, { code: e.code, param: e.param });

/** Write one SSE event, respecting backpressure. */
async function writeEvent(res: ServerResponse, data: string): Promise<void> {
  if (!res.write(`data: ${data}\n\n`)) {
    await new Promise<void>((resolve) => {
      const done = () => {
        res.off('drain', done);
        res.off('close', done);
        resolve();
      };
      res.on('drain', done);
      res.on('close', done);
    });
  }
}

interface Attempt {
  candidate: Candidate;
  ctx: UpstreamCtx;
}

export function inferenceRoutes(app: FastifyInstance, deps: InferenceDeps): void {
  const requireApiKey = apiKeyGuard(deps);

  async function rateLimit(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const key = req.apiKey;
    if (!key) throw new Error('rateLimit before requireApiKey');
    const r = await consume(deps.redis, [
      { key: `key:${key.apiKeyId}`, perMinute: deps.env.RATE_LIMIT_RPM_PER_KEY },
      { key: `acct:${key.accountId}`, perMinute: deps.env.RATE_LIMIT_RPM_PER_ACCOUNT },
    ]);
    void reply.header('x-ratelimit-limit-requests', String(r.limit));
    void reply.header('x-ratelimit-remaining-requests', String(r.remaining));
    if (!r.allowed) {
      void reply.header('retry-after', String(Math.max(1, Math.ceil(r.retryAfterMs / 1000))));
      throw new AppError(
        429,
        'rate_limit_error',
        `Rate limit reached for requests (${r.limit} per minute ${r.limitedBy?.startsWith('acct') ? 'per account' : 'per API key'}). Please retry after a short wait.`,
        { code: 'rate_limit_exceeded' },
      );
    }
  }

  const preHandler = [requireApiKey, rateLimit];

  // ---- GET /v1/models ---------------------------------------------------------------
  app.get('/v1/models', { preHandler }, async () => {
    const catalog = await deps.catalog.get();
    const { models, routes, providers, aliases } = catalog.router;
    const providerById = new Map(providers.map((p) => [p.id, p]));
    const reachable = new Set(
      routes
        .filter((r) => {
          const p = providerById.get(r.providerId);
          return r.active && p?.status === 'active' && credentialFor(catalog, p) !== null;
        })
        .map((r) => r.modelId),
    );
    const visibleModels = models.filter((m) => m.active && reachable.has(m.id));
    const visibleIds = new Set(visibleModels.map((m) => m.id));
    const data = [
      ...visibleModels.map((m) => ({
        id: m.slug,
        object: 'model' as const,
        created: Math.floor((catalog.modelMeta.get(m.id)?.createdAt.getTime() ?? 0) / 1000),
        owned_by: catalog.modelMeta.get(m.id)?.vendor ?? 'unknown',
      })),
      ...aliases
        .filter((a) => a.modelIds.some((id) => visibleIds.has(id)))
        .map((a) => ({
          id: a.alias,
          object: 'model' as const,
          created: Math.floor((catalog.aliasMeta.get(a.alias)?.createdAt.getTime() ?? 0) / 1000),
          owned_by: 'nacre',
        })),
    ];
    return { object: 'list' as const, data };
  });

  // ---- POST /v1/chat/completions ----------------------------------------------------
  app.post('/v1/chat/completions', { preHandler }, async (req, reply) => {
    const body = chatCompletionRequestSchema.parse(req.body);
    const apiKey = req.apiKey;
    if (!apiKey) throw new Error('unreachable: requireApiKey sets apiKey');
    const catalog = await deps.catalog.get();
    const now = Date.now();

    const stats = await deps.stats.snapshot(catalog.router.routes, now);
    const result = selectProviders(
      {
        model: body.model,
        needs: requiredCapabilities(body),
        maxOutputTokens: body.max_completion_tokens ?? body.max_tokens ?? null,
        allowModelFallback: false,
      },
      catalog.router,
      {
        now,
        statsFor: (p, m) =>
          stats.get(`${p}/${m}`) ?? { ewmaTtftMs: null, circuit: newCircuit(now), inFlight: 0 },
        credentialFor: (p) => credentialFor(catalog, p),
      },
    );
    if (!result.ok) throw routeError(result.error);

    // Abort upstream work if the client goes away.
    const clientGone = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) clientGone.abort();
    });

    const attempts: Attempt[] = [];
    for (const candidate of result.candidates.slice(0, MAX_ATTEMPTS)) {
      const info = catalog.providers.get(candidate.provider.id);
      if (!info) continue;
      attempts.push({
        candidate,
        ctx: {
          baseUrl: info.baseUrl,
          apiKey: '', // resolved just before the call
          upstreamModelName: candidate.route.upstreamModelName,
          maxOutputTokens: candidate.model.maxOutputTokens,
          extraHeaders: info.extraHeaders,
          unsupportedParams: info.unsupportedParams,
          firstTokenTimeoutMs: info.firstTokenTimeoutMs,
          idleTimeoutMs: IDLE_TIMEOUT_MS,
          totalTimeoutMs: TOTAL_TIMEOUT_MS,
          signal: clientGone.signal,
        },
      });
    }

    const started = performance.now();
    let lastError: CanonicalError | null = null;

    for (const [index, attempt] of attempts.entries()) {
      const { candidate } = attempt;
      const info = catalog.providers.get(candidate.provider.id);
      const adapter = info ? getAdapter(info.adapter) : null;
      if (!info || !adapter) continue;

      const release = await deps.stats.acquire(candidate.provider.id, candidate.model.id);
      const t0 = performance.now();
      try {
        const ctx: UpstreamCtx = {
          ...attempt.ctx,
          apiKey: resolveApiKey(catalog, info.id, deps.masterKey),
        };
        const log = {
          requestId: req.id,
          accountId: apiKey.accountId,
          apiKeyId: apiKey.apiKeyId,
          model: candidate.model.slug,
          provider: info.slug,
          attempt: index + 1,
        };

        if (body.stream !== true) {
          const completion = await adapter.chat(body, ctx);
          const latencyMs = Math.round(performance.now() - t0);
          await deps.stats.record(
            candidate.provider.id,
            candidate.model.id,
            { success: true, ttftMs: latencyMs },
            Date.now(),
          );
          logUsage(req, catalog, candidate, completion.usage, {
            ...log,
            latencyMs,
            ttftMs: latencyMs,
            stream: false,
          });
          void reply.header('x-nacre-provider', anonProvider(info.id));
          return { ...completion, id: `chatcmpl-${req.id}`, model: candidate.model.slug };
        }

        // Streaming: fetch the first chunk before committing, so failures can still fall back.
        const stream = await adapter.chatStream(body, ctx);
        const iterator = stream[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done) {
          throw new AppError(502, 'upstream_error', 'Upstream provider returned an empty stream.');
        }
        const ttftMs = Math.round(performance.now() - t0);
        await streamToClient(
          req,
          reply,
          body,
          candidate,
          info.id,
          adapter,
          first.value,
          iterator,
          (usage, ok, error) => {
            deps.stats
              .record(
                candidate.provider.id,
                candidate.model.id,
                { success: ok, ttftMs },
                Date.now(),
              )
              .catch((err: unknown) => {
                req.log.warn({ err }, 'failed to record router stats');
              });
            logUsage(req, catalog, candidate, usage, {
              ...log,
              latencyMs: Math.round(performance.now() - t0),
              ttftMs,
              stream: true,
              ...(error ? { streamError: error.code } : {}),
            });
          },
        );
        // Hijacked: the response was written directly; nothing for Fastify to send.
        return;
      } catch (e) {
        const ce: CanonicalError =
          e instanceof AppError
            ? {
                status: e.statusCode,
                type: e.type,
                message: e.message,
                code: e.code,
                param: e.param,
                retryable: true,
              }
            : adapter.mapError(e);
        lastError = ce;
        const providerFault = ce.retryable && ce.code !== 'client_closed';
        if (providerFault) {
          await deps.stats.record(
            candidate.provider.id,
            candidate.model.id,
            { success: false },
            Date.now(),
          );
        }
        req.log.warn(
          {
            provider: info.slug,
            model: candidate.model.slug,
            attempt: index + 1,
            code: ce.code,
            status: ce.status,
          },
          'upstream attempt failed',
        );
        if (!ce.retryable || clientGone.signal.aborted) break;
      } finally {
        await release();
      }
    }

    req.log.warn(
      { elapsedMs: Math.round(performance.now() - started), attempts: attempts.length },
      'all upstream attempts failed',
    );
    throw fromCanonical(
      lastError ?? {
        status: 503,
        type: 'api_error',
        message: 'No provider is currently available.',
        code: 'no_provider_available',
        param: null,
        retryable: false,
      },
    );
  });
}

/** Relay a stream that has already produced its first chunk. Errors become an SSE error event. */
async function streamToClient(
  req: FastifyRequest,
  reply: FastifyReply,
  body: ChatCompletionRequest,
  candidate: Candidate,
  providerId: string,
  adapter: ProviderAdapter,
  first: ChatCompletionChunk,
  rest: AsyncIterator<ChatCompletionChunk>,
  done: (usage: Usage | undefined, ok: boolean, error?: CanonicalError) => void,
): Promise<void> {
  const includeUsage = body.stream_options?.include_usage === true;
  const id = `chatcmpl-${req.id}`;
  let usage: Usage | undefined;

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-request-id': req.id,
    'x-nacre-provider': anonProvider(providerId),
    'x-ratelimit-limit-requests': String(reply.getHeader('x-ratelimit-limit-requests') ?? ''),
    'x-ratelimit-remaining-requests': String(
      reply.getHeader('x-ratelimit-remaining-requests') ?? '',
    ),
  });

  const relay = async (chunk: ChatCompletionChunk) => {
    if (chunk.usage) usage = chunk.usage;
    const isUsageOnly = chunk.choices.length === 0;
    if (isUsageOnly && !includeUsage) return;
    const out: ChatCompletionChunk = { ...chunk, id, model: candidate.model.slug };
    if (!includeUsage) delete out.usage;
    await writeEvent(res, JSON.stringify(out));
  };

  try {
    await relay(first);
    for (;;) {
      if (res.destroyed) break;
      const next = await rest.next();
      if (next.done) break;
      await relay(next.value);
    }
    if (!res.destroyed) {
      await writeEvent(res, '[DONE]');
      res.end();
    }
    done(usage, true);
  } catch (e) {
    const err = adapter.mapError(e);
    if (!res.destroyed) {
      // After the first token we can't retry; tell the client in-band (OpenAI SDKs raise this).
      await writeEvent(
        res,
        JSON.stringify(apiErrorBody(err.type, err.message, { code: err.code })),
      );
      res.end();
    }
    // A client disconnect isn't the provider's fault.
    done(usage, err.code === 'client_closed', err);
    await rest.return?.();
  }
}

function logUsage(
  req: FastifyRequest,
  catalog: LoadedCatalog,
  candidate: Candidate,
  usage: Usage | undefined | null,
  meta: Record<string, unknown>,
): void {
  const price = catalog.prices.get(candidate.model.id);
  const inputTokens = usage?.prompt_tokens ?? 0;
  const outputTokens = usage?.completion_tokens ?? 0;
  const priceMicros = price
    ? tokenCostMicros(inputTokens, price.inMicrosPer1M) +
      tokenCostMicros(outputTokens, price.outMicrosPer1M)
    : 0n;
  const costMicros =
    tokenCostMicros(inputTokens, candidate.route.costInMicrosPer1M) +
    tokenCostMicros(outputTokens, candidate.route.costOutMicrosPer1M);
  // Metadata only — never prompts or completions. Persisted as UsageEvent in M4.
  req.log.info(
    {
      ...meta,
      inputTokens,
      outputTokens,
      cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
      usageMissing: !usage,
      priceMicros: priceMicros.toString(),
      costMicros: costMicros.toString(),
      credentialSource: candidate.credential,
    },
    'inference usage',
  );
}
