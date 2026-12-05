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
import type { Holds } from '../../billing/holds.js';
import {
  computeCharges,
  estimateHoldMicros,
  recordUsage,
  returnByokQuota,
  takeByokQuota,
  usd,
  type Charges,
  type UsageRecord,
} from '../../billing/metering.js';
import type { RedisClient } from '../../lib/redis.js';
import { apiKeyGuard } from './api-key-auth.js';
import type { CatalogCache, LoadedCatalog } from './catalog.js';
import type { Notifier } from '../../lib/notify.js';
import {
  credentialFor,
  loadRoutingState,
  markCredentialInvalid,
  resolveApiKey,
} from '../byok/state.js';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import type { AgentHub } from '../agents/hub.js';
import { createMinerFetch } from '../miners/fetch.js';
import { anonProvider } from '../usage/provider-label.js';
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
  notifier: Notifier;
  holds: Holds;
  guards: AuthGuards;
  /** Miner endpoints behind the Nacre agent (M13). */
  agents?: AgentHub | null;
}

const CAPABILITY_TEXT = {
  supportsTools: { label: 'tool calling', param: 'tools' },
  supportsVision: { label: 'image inputs', param: 'messages' },
  supportsJsonMode: { label: 'JSON mode', param: 'response_format' },
} as const;

function routeError(e: RouteError, catalog: LoadedCatalog): AppError {
  switch (e.kind) {
    case 'byok_invalid': {
      const names = e.providerIds
        .map((id) => catalog.providers.get(id)?.name ?? 'the provider')
        .join(', ');
      return providerKeyInvalid(names);
    }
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

const providerKeyInvalid = (providerNames: string) =>
  new AppError(
    403,
    'permission_error',
    `Your saved ${providerNames} API key was rejected by the provider. Update it in the Erica CFO Labs dashboard under Provider keys.`,
    { code: 'provider_key_invalid' },
  );

function insufficientCredits(
  holdMicros: bigint,
  availableMicros: bigint,
  body: ChatCompletionRequest,
): AppError {
  const available = availableMicros > 0n ? availableMicros : 0n;
  const hint =
    body.max_tokens == null && body.max_completion_tokens == null
      ? ', or set max_tokens to reserve less'
      : '';
  return new AppError(
    402,
    'insufficient_quota',
    `You don't have enough credits for this request: it may cost up to ${usd(holdMicros)} and ${usd(available)} is available. Add credits in the Erica CFO Labs dashboard${hint}.`,
    { code: 'insufficient_quota' },
  );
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
  // Miner URLs are user input: calls to them go through the SSRF-guarded fetch.
  const minerFetch = createMinerFetch({
    allowPrivate: deps.env.MINER_ALLOW_PRIVATE_URLS === 'true',
    agents: deps.agents ?? null,
  });

  async function rateLimit(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const key = req.apiKey;
    if (!key) throw new Error('rateLimit before requireApiKey');
    const r = await consume(deps.redis, [
      {
        key: `key:${key.apiKeyId ?? `playground:${key.accountId}`}`,
        perMinute: deps.env.RATE_LIMIT_RPM_PER_KEY,
      },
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
  app.get('/v1/models', { preHandler }, async (req) => {
    const apiKey = req.apiKey;
    if (!apiKey) throw new Error('unreachable: requireApiKey sets apiKey');
    const [catalog, state] = await Promise.all([
      deps.catalog.get(),
      loadRoutingState(deps.db, apiKey.accountId),
    ]);
    const { models, routes, providers, aliases } = catalog.router;
    const providerById = new Map(providers.map((p) => [p.id, p]));
    const reachable = new Set(
      routes
        .filter((r) => {
          const p = providerById.get(r.providerId);
          if (!r.active || p?.status !== 'active') return false;
          const c = credentialFor(catalog, state, p);
          return c === 'byok' || c === 'platform';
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
  async function chatCompletions(req: FastifyRequest, reply: FastifyReply) {
    const body = chatCompletionRequestSchema.parse(req.body);
    const apiKey = req.apiKey;
    if (!apiKey) throw new Error('unreachable: requireApiKey sets apiKey');
    const [catalog, state] = await Promise.all([
      deps.catalog.get(),
      loadRoutingState(deps.db, apiKey.accountId),
    ]);
    const now = Date.now();

    const stats = await deps.stats.snapshot(catalog.router.routes, now);
    const result = selectProviders(
      {
        model: body.model,
        needs: requiredCapabilities(body),
        maxOutputTokens: body.max_completion_tokens ?? body.max_tokens ?? null,
        allowModelFallback: state.allowModelFallback,
        platformFallback: state.allowPlatformFallback,
        miners: {
          share: deps.env.MINER_SHARE_BPS / 10_000,
          // Routing draws, not security: Math.random is fine here.
          roll: [Math.random(), Math.random()],
          // Paid plans are premium traffic: only trusted miners serve it.
          minTrust: state.plan === 'free' ? 0 : deps.env.MINER_PREMIUM_MIN_TRUST,
        },
      },
      catalog.router,
      {
        now,
        statsFor: (p, m) =>
          stats.get(`${p}/${m}`) ?? { ewmaTtftMs: null, circuit: newCircuit(now), inFlight: 0 },
        credentialFor: (p) => credentialFor(catalog, state, p),
      },
    );
    if (!result.ok) {
      // A byok_only account without any saved key: say what it needs.
      const error =
        result.error.kind === 'no_provider_available' &&
        state.policy === 'byok_only' &&
        state.credentials.size === 0
          ? { kind: 'byok_required' as const, model: result.error.model }
          : result.error;
      throw routeError(error, catalog);
    }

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
          ...(info.kind === 'miner' ? { fetch: minerFetch } : {}),
        },
      });
    }

    // ---- Reserve funds before calling any provider ------------------------------------
    const tried = attempts.map((a) => a.candidate);
    let quotaKey: string | null = null;
    if (tried.some((c) => c.credential === 'byok')) {
      const q = await takeByokQuota(deps.redis, apiKey.accountId, state.plan, deps.env);
      if (!q.ok) {
        throw new AppError(
          429,
          'rate_limit_error',
          `Your ${state.plan} plan includes ${q.limit} bring-your-own-key requests per month and they're used up. Upgrade your plan in the Erica CFO Labs dashboard.`,
          { code: 'byok_quota_exceeded' },
        );
      }
      if (q.limit > 0) quotaKey = q.key;
    }
    const holdMicros = estimateHoldMicros(body, tried, catalog, state.plan, deps.env);
    let holdPlaced = false;
    if (holdMicros > 0n) {
      const hold = await deps.holds.place(
        apiKey.accountId,
        req.id,
        holdMicros,
        state.creditLimitMicros,
      );
      if (!hold.ok) {
        if (quotaKey) await returnByokQuota(deps.redis, quotaKey);
        throw insufficientCredits(holdMicros, hold.availableMicros, body);
      }
      holdPlaced = true;
    }

    const promptChars = JSON.stringify(body.messages).length;
    // An object, not a `let`: it is set inside the closure, which control-flow analysis can't see.
    const usage = { recorded: false };
    /** Persist usage + ledger debit exactly once, then settle the hold. */
    const record = async (
      r: Omit<UsageRecord, 'requestId' | 'accountId' | 'apiKeyId' | 'stream'>,
      meta: Record<string, unknown>,
    ) => {
      if (usage.recorded) return;
      usage.recorded = true;
      const full: UsageRecord = {
        ...r,
        minerId: r.candidate
          ? (catalog.providers.get(r.candidate.provider.id)?.minerId ?? null)
          : null,
        requestId: req.id,
        accountId: apiKey.accountId,
        apiKeyId: apiKey.apiKeyId,
        stream: body.stream === true,
      };
      logCharges(req, full, state.plan, meta);
      try {
        await recordUsage({ db: deps.db, holds: deps.holds }, full, holdPlaced);
      } catch (err) {
        // The hold expires on its own; never fail the user's response over bookkeeping.
        req.log.error({ err }, 'failed to record usage');
      }
    };
    const charge = (
      candidate: Candidate,
      usage: Usage | null | undefined,
      outputChars: number,
    ): Charges =>
      computeCharges(candidate, catalog, usage, { promptChars, outputChars }, state.plan, deps.env);

    const started = performance.now();
    let lastError: CanonicalError | null = null;
    let lastCandidate: Candidate | null = null;
    // Set when an upstream rejected the account's own key (BYOK).
    let rejectedByokProvider: string | null = null;

    try {
      for (const [index, attempt] of attempts.entries()) {
        const { candidate } = attempt;
        lastCandidate = candidate;
        const info = catalog.providers.get(candidate.provider.id);
        const adapter = info ? getAdapter(info.adapter) : null;
        if (!info || !adapter) continue;

        const release = await deps.stats.acquire(candidate.provider.id, candidate.model.id);
        const t0 = performance.now();
        try {
          const ctx: UpstreamCtx = {
            ...attempt.ctx,
            apiKey: resolveApiKey(catalog, state, info.id, candidate.credential, deps.masterKey),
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
            const message = completion.choices[0]?.message;
            const outputChars =
              (message?.content?.length ?? 0) +
              (message?.tool_calls ?? []).reduce(
                (n, t) => n + t.function.arguments.length + t.function.name.length,
                0,
              );
            await record(
              {
                candidate,
                modelSlug: candidate.model.slug,
                charges: charge(candidate, completion.usage, outputChars),
                status: 'success',
                latencyMs,
                ttftMs: latencyMs,
              },
              log,
            );
            void reply.header('x-nacre-provider', anonProvider(info.id));
            return { ...completion, id: `chatcmpl-${req.id}`, model: candidate.model.slug };
          }

          // Streaming: fetch the first chunk before committing, so failures can still fall back.
          const stream = await adapter.chatStream(body, ctx);
          const iterator = stream[Symbol.asyncIterator]();
          const first = await iterator.next();
          if (first.done) {
            throw new AppError(
              502,
              'upstream_error',
              'Upstream provider returned an empty stream.',
            );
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
            async (usage, ok, error, outputChars) => {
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
              // Tokens were generated even if the stream ended badly, so they are charged.
              await record(
                {
                  candidate,
                  modelSlug: candidate.model.slug,
                  charges: charge(candidate, usage, outputChars),
                  status: ok
                    ? 'success'
                    : error?.code === 'client_closed'
                      ? 'client_closed'
                      : 'error',
                  errorCode: error?.code ?? null,
                  latencyMs: Math.round(performance.now() - t0),
                  ttftMs,
                },
                log,
              );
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
          const byok = candidate.credential === 'byok';
          if (byok && ce.code === 'upstream_auth_failed') {
            rejectedByokProvider = info.name;
            await markCredentialInvalid(deps, req, state, info.id, info.name);
          }
          // A bad, rate-limited or out-of-credit customer key says nothing about the
          // provider's health.
          const customerKeyIssue =
            byok &&
            (ce.code === 'upstream_auth_failed' ||
              ce.code === 'upstream_rate_limited' ||
              ce.code === 'upstream_insufficient_credit');
          const providerFault = ce.retryable && ce.code !== 'client_closed' && !customerKeyIssue;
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
      if (rejectedByokProvider && lastError?.code === 'upstream_auth_failed') {
        throw providerKeyInvalid(rejectedByokProvider);
      }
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
    } finally {
      if (!usage.recorded) {
        // No successful provider call: record the attempt (no charge) and free the hold.
        await record(
          {
            candidate: lastCandidate,
            modelSlug: lastCandidate?.model.slug ?? body.model,
            charges: null,
            status: clientGone.signal.aborted ? 'client_closed' : 'error',
            errorCode: lastError?.code ?? null,
            latencyMs: Math.round(performance.now() - started),
          },
          { requestId: req.id, accountId: apiKey.accountId },
        );
        if (quotaKey) await returnByokQuota(deps.redis, quotaKey);
      }
    }
  }

  app.post('/v1/chat/completions', { preHandler }, chatCompletions);

  // ---- Dashboard playground ---------------------------------------------------------------
  // The same gateway, billed to the account the same way, but authenticated by the dashboard
  // session instead of an API key, so people can try models before (or without) creating
  // one. Usage rows have no apiKeyId and show as "Playground".
  async function playgroundIdentity(req: FastifyRequest): Promise<void> {
    const { account } = await ensureUserAndAccount(deps.db, authOf(req));
    if (account.status !== 'active') {
      throw new AppError(403, 'permission_error', 'This account is suspended.', {
        code: 'account_suspended',
      });
    }
    req.apiKey = { apiKeyId: null, accountId: account.id };
  }
  app.post(
    '/api/playground/chat/completions',
    {
      preHandler: [deps.guards.requireUser, deps.guards.requireMfa, playgroundIdentity, rateLimit],
    },
    chatCompletions,
  );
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
  done: (
    usage: Usage | undefined,
    ok: boolean,
    error: CanonicalError | undefined,
    outputChars: number,
  ) => Promise<void>,
): Promise<void> {
  const includeUsage = body.stream_options?.include_usage === true;
  const id = `chatcmpl-${req.id}`;
  let usage: Usage | undefined;
  // For estimating tokens if the upstream never reports usage (e.g. client disconnect).
  let outputChars = 0;

  reply.hijack();
  const res = reply.raw;
  // After hijack() Fastify no longer sends the headers queued on the reply, so carry them
  // over: CORS (the dashboard playground streams from the browser), rate-limit, request id.
  const queued = Object.fromEntries(
    Object.entries(reply.getHeaders()).filter(
      (e): e is [string, string | number | string[]] => e[1] !== undefined,
    ),
  );
  res.writeHead(200, {
    ...queued,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-request-id': req.id,
    'x-nacre-provider': anonProvider(providerId),
  });

  const relay = async (chunk: ChatCompletionChunk) => {
    if (chunk.usage) usage = chunk.usage;
    for (const c of chunk.choices) {
      outputChars += c.delta.content?.length ?? 0;
      for (const t of c.delta.tool_calls ?? [])
        outputChars += (t.function?.arguments?.length ?? 0) + (t.function?.name?.length ?? 0);
    }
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
    // Record usage before the client sees [DONE] (SDKs resolve on it), so a finished stream
    // is always already accounted for.
    await done(usage, true, undefined, outputChars);
    if (!res.destroyed) await writeEvent(res, '[DONE]');
    if (!res.destroyed) res.end();
  } catch (e) {
    const err = adapter.mapError(e);
    // Account first (as above). A client disconnect isn't the provider's fault.
    await done(usage, err.code === 'client_closed', err, outputChars);
    if (!res.destroyed) {
      // After the first token we can't retry; tell the client in-band (OpenAI SDKs raise this).
      await writeEvent(
        res,
        JSON.stringify(apiErrorBody(err.type, err.message, { code: err.code })),
      );
    }
    if (!res.destroyed) res.end();
    await rest.return?.();
  }
}

function logCharges(
  req: FastifyRequest,
  r: UsageRecord,
  plan: string,
  meta: Record<string, unknown>,
): void {
  const c = r.charges;
  // Metadata only — never prompts, completions or keys.
  req.log.info(
    {
      ...meta,
      status: r.status,
      inputTokens: c?.inputTokens ?? 0,
      outputTokens: c?.outputTokens ?? 0,
      cachedTokens: c?.cachedTokens ?? 0,
      usageEstimated: c?.usageEstimated ?? false,
      priceMicros: (c?.priceMicros ?? 0n).toString(),
      costMicros: (c?.costMicros ?? 0n).toString(),
      platformFeeMicros: (c?.platformFeeMicros ?? 0n).toString(),
      equivalentValueMicros: (c?.equivalentValueMicros ?? 0n).toString(),
      credentialSource: r.candidate?.credential ?? null,
      plan,
    },
    'inference usage',
  );
}
