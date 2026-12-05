import {
  chatCompletionChunkShape,
  chatCompletionShape,
  type ChatCompletionChunk,
  type ChatCompletionRequest,
} from '@nacre/shared';
import { EventSourceParserStream } from 'eventsource-parser/stream';
import { canonicalChunk, canonicalCompletion } from './canonical.js';
import { badResponse, fromHttpStatus, mapUnknownError } from './errors.js';
import { CallController } from './timeouts.js';
import {
  UpstreamError,
  type ProviderAdapter,
  type UpstreamCtx,
  type UpstreamModel,
} from './types.js';

const DEFAULT_IDLE_MS = 120_000;
const DEFAULT_TOTAL_MS = 600_000;

/** Request body for an OpenAI-compatible upstream: model rewritten, params filtered. */
export function buildBody(
  req: ChatCompletionRequest,
  ctx: UpstreamCtx,
  stream: boolean,
): Record<string, unknown> {
  const drop = new Set(ctx.unsupportedParams ?? []);
  drop.add('stream_options');
  const kept = Object.entries(req).filter(([k]) => !drop.has(k));
  const body: Record<string, unknown> = {
    ...Object.fromEntries(kept),
    model: ctx.upstreamModelName,
    stream,
  };
  // Always ask for usage so we can meter; the gateway decides whether the client sees it.
  if (stream) body.stream_options = { include_usage: true };
  return body;
}

function headers(ctx: UpstreamCtx, stream: boolean): Record<string, string> {
  return {
    ...ctx.extraHeaders,
    authorization: `Bearer ${ctx.apiKey}`,
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
  };
}

const url = (ctx: UpstreamCtx, path: string) => `${ctx.baseUrl.replace(/\/+$/, '')}${path}`;

async function readErrorBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function post(
  ctx: UpstreamCtx,
  call: CallController,
  body: Record<string, unknown>,
  stream: boolean,
): Promise<Response> {
  const doFetch = ctx.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url(ctx, '/chat/completions'), {
      method: 'POST',
      headers: headers(ctx, stream),
      body: JSON.stringify(body),
      signal: call.signal,
    });
  } catch (e) {
    throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
  }
  if (!res.ok) throw new UpstreamError(fromHttpStatus(res.status, await readErrorBody(res)));
  return res;
}

/**
 * Adapter for upstreams that speak the OpenAI Chat Completions API (OpenAI, OpenRouter,
 * Together, Groq, …): model-name rewrite and parameter filtering on the way out; responses
 * are reduced to the OpenAI format (canonical.ts) so provider-specific fields never leak.
 */
export const openAICompatAdapter: ProviderAdapter = {
  kind: 'openai_compat',

  mapError: mapUnknownError,

  async chat(req, ctx) {
    const call = new CallController(ctx.signal);
    call.arm(ctx.totalTimeoutMs ?? DEFAULT_TOTAL_MS, 'total_timeout');
    try {
      const res = await post(ctx, call, buildBody(req, ctx, false), false);
      let json: unknown;
      try {
        json = await res.json();
      } catch (e) {
        if (call.signal.aborted)
          throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
        throw badResponse('not JSON');
      }
      if (!chatCompletionShape.safeParse(json).success) throw badResponse('missing choices');
      return canonicalCompletion(json);
    } finally {
      call.dispose();
    }
  },

  async chatStream(req, ctx) {
    const call = new CallController(ctx.signal);
    call.arm(ctx.firstTokenTimeoutMs, 'first_token_timeout');
    let res: Response;
    try {
      res = await post(ctx, call, buildBody(req, ctx, true), true);
    } catch (e) {
      call.dispose();
      throw e;
    }
    const upstreamBody = res.body;
    if (!upstreamBody) {
      call.dispose();
      throw badResponse('empty body');
    }
    const events = upstreamBody
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream());

    async function* iterate(): AsyncGenerator<ChatCompletionChunk> {
      const reader = events.getReader();
      let finished = false;
      try {
        for (;;) {
          let next: Awaited<ReturnType<typeof reader.read>>;
          try {
            next = await reader.read();
          } catch (e) {
            throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
          }
          if (next.done) {
            // Closed without [DONE]: the stream was cut off, not finished.
            throw badResponse('stream ended before [DONE]');
          }
          if (next.value.data === '[DONE]') {
            finished = true;
            return;
          }
          const data = next.value.data;
          let parsed: unknown;
          try {
            parsed = JSON.parse(data);
          } catch {
            throw badResponse('malformed stream event');
          }
          if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
            const status = Number((parsed as { error?: { code?: unknown } }).error?.code) || 500;
            throw new UpstreamError(fromHttpStatus(status >= 400 ? status : 500, parsed));
          }
          if (!chatCompletionChunkShape.safeParse(parsed).success)
            throw badResponse('malformed chunk');
          // After any chunk, switch from first-token to idle timeout.
          call.arm(ctx.idleTimeoutMs ?? DEFAULT_IDLE_MS, 'idle_timeout');
          yield canonicalChunk(parsed);
        }
      } finally {
        call.dispose();
        // Consumer stopped early or we failed: abort the connection and cancel the stream
        // so the upstream stops generating (and billing) tokens nobody will read.
        if (!finished) {
          call.controller.abort();
          await reader.cancel().catch(() => undefined);
        }
        reader.releaseLock();
      }
    }
    return iterate();
  },

  async listModels(ctx): Promise<UpstreamModel[]> {
    const call = new CallController(ctx.signal);
    call.arm(ctx.firstTokenTimeoutMs, 'first_token_timeout');
    try {
      const doFetch = ctx.fetch ?? fetch;
      let res: Response;
      try {
        res = await doFetch(url(ctx, '/models'), {
          headers: headers(ctx, false),
          signal: call.signal,
        });
      } catch (e) {
        throw new UpstreamError(mapUnknownError(call.translate(e)), { cause: e });
      }
      if (!res.ok) throw new UpstreamError(fromHttpStatus(res.status, await readErrorBody(res)));
      const json = (await res.json()) as { data?: { id?: unknown }[] };
      return (json.data ?? []).flatMap((m) => (typeof m.id === 'string' ? [{ id: m.id }] : []));
    } finally {
      call.dispose();
    }
  },
};
