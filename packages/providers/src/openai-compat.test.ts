import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ChatCompletionRequest } from '@nacre/shared';
import { describe, expect, it } from 'vitest';
import {
  getAdapter,
  openAICompatAdapter as adapter,
  scrub,
  UpstreamError,
  type UpstreamCtx,
} from './index.js';

const fixture = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../fixtures/openai_compat/${name}`, import.meta.url)),
    'utf8',
  );

const req: ChatCompletionRequest = {
  model: 'vendor/public-id',
  messages: [{ role: 'user', content: 'Hello' }],
  temperature: 0.2,
  seed: 7,
};

interface Captured {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

/**
 * Stream `text` in small pieces so the SSE parser must handle chunk boundaries. Like a
 * real fetch body, it errors when the request's signal aborts.
 */
function streamOf(
  text: string,
  opts: { hangAfter?: boolean; onCancel?: () => void; signal?: AbortSignal } = {},
): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    start(c) {
      opts.signal?.addEventListener(
        'abort',
        () => {
          opts.onCancel?.();
          c.error(opts.signal?.reason);
        },
        { once: true },
      );
    },
    pull(c) {
      if (i >= bytes.length) {
        if (!opts.hangAfter) c.close();
        return opts.hangAfter ? new Promise(() => undefined) : undefined;
      }
      c.enqueue(bytes.slice(i, i + 17));
      i += 17;
      return undefined;
    },
    cancel() {
      opts.onCancel?.();
    },
  });
}

function fakeFetch(
  respond: (signal: AbortSignal) => Response | Promise<Response>,
  captured: Captured[] = [],
) {
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const raw = typeof init?.body === 'string' ? init.body : '{}';
    captured.push({ url, init: init ?? {}, body: JSON.parse(raw) as Record<string, unknown> });
    const signal = init?.signal as AbortSignal;
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          reject(signal.reason as Error);
        },
        { once: true },
      );
      Promise.resolve(respond(signal)).then(resolve, reject);
    });
  }) as typeof fetch;
  return f;
}

const hang = () => new Promise<Response>(() => undefined);
const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } });
const sse = (body: ReadableStream<Uint8Array>) =>
  new Response(body, { headers: { 'content-type': 'text/event-stream' } });

function ctx(f: typeof fetch, extra: Partial<UpstreamCtx> = {}): UpstreamCtx {
  return {
    baseUrl: 'https://upstream.test/v1/',
    apiKey: 'sk-platform-SECRET',
    upstreamModelName: 'org/Upstream-Model',
    extraHeaders: { 'x-title': 'Nacre' },
    unsupportedParams: ['seed'],
    firstTokenTimeoutMs: 1_000,
    fetch: f,
    ...extra,
  };
}

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof UpstreamError) return e.error;
    throw e;
  }
  throw new Error('expected an UpstreamError');
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe('openai_compat — non-streaming', () => {
  it('rewrites the model, strips unsupported params, sends auth + extra headers', async () => {
    const captured: Captured[] = [];
    const res = await adapter.chat(
      { ...req, stream_options: { include_usage: true } },
      ctx(fakeFetch(() => json(fixture('chat.json')), captured)),
    );
    expect(res).toEqual(JSON.parse(fixture('chat.json')));
    const [call] = captured;
    expect(call?.url).toBe('https://upstream.test/v1/chat/completions');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.headers).toMatchObject({
      authorization: 'Bearer sk-platform-SECRET',
      'x-title': 'Nacre',
      accept: 'application/json',
    });
    expect(call?.body).toEqual({
      model: 'org/Upstream-Model',
      messages: req.messages,
      temperature: 0.2,
      stream: false,
    });
  });

  it('passes tool calls through', async () => {
    const res = await adapter.chat(req, ctx(fakeFetch(() => json(fixture('chat-tool-call.json')))));
    expect(res.choices[0]?.message.tool_calls?.[0]?.function.name).toBe('get_weather');
    expect(res.choices[0]?.finish_reason).toBe('tool_calls');
  });

  it('maps 400 to a non-retryable invalid_request_error with the upstream param', async () => {
    const e = await failure(
      adapter.chat(req, ctx(fakeFetch(() => json(fixture('error-400.json'), 400)))),
    );
    expect(e).toMatchObject({
      status: 400,
      type: 'invalid_request_error',
      param: 'temperature',
      retryable: false,
    });
    expect(e.message).toContain("'temperature'");
  });

  it('maps 401 to a retryable upstream error and never echoes key fragments', async () => {
    const e = await failure(
      adapter.chat(req, ctx(fakeFetch(() => json(fixture('error-401.json'), 401)))),
    );
    expect(e).toMatchObject({ status: 502, code: 'upstream_auth_failed', retryable: true });
    expect(JSON.stringify(e)).not.toContain('sk-proj');
  });

  it('maps 402 to retryable upstream_insufficient_credit without echoing the balance', async () => {
    // Shape of an OpenRouter 402 (https://openrouter.ai/docs/api_reference/errors-and-debugging).
    const body = {
      error: {
        code: 402,
        message:
          'This request requires more credits, or fewer max_tokens. You requested up to 131072 tokens, but can only afford 1234.',
      },
    };
    const e = await failure(
      adapter.chat(req, ctx(fakeFetch(() => json(JSON.stringify(body), 402)))),
    );
    expect(e).toMatchObject({
      status: 502,
      code: 'upstream_insufficient_credit',
      retryable: true,
    });
    expect(e.message).toContain('max_tokens');
    expect(e.message).not.toContain('1234');
  });

  it.each([
    [429, 429, 'upstream_rate_limited', true],
    [404, 502, 'upstream_model_unavailable', true],
    [503, 502, 'upstream_error', true],
    [408, 502, 'upstream_error', true],
    [418, 502, 'upstream_error', false],
  ])('maps HTTP %i → %i %s (retryable=%s)', async (status, mapped, code, retryable) => {
    const e = await failure(adapter.chat(req, ctx(fakeFetch(() => json('not json', status)))));
    expect(e).toMatchObject({ status: mapped, code, retryable });
  });

  it('treats network failures and invalid bodies as retryable', async () => {
    const boom = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    expect(await failure(adapter.chat(req, ctx(boom)))).toMatchObject({
      code: 'upstream_unreachable',
      retryable: true,
    });
    expect(await failure(adapter.chat(req, ctx(fakeFetch(() => json('<html>')))))).toMatchObject({
      code: 'upstream_bad_response',
    });
    expect(
      await failure(adapter.chat(req, ctx(fakeFetch(() => json('{"id":"x"}'))))),
    ).toMatchObject({ code: 'upstream_bad_response' });
  });

  it('times out with a retryable upstream_timeout', async () => {
    const e = await failure(adapter.chat(req, ctx(fakeFetch(hang), { totalTimeoutMs: 20 })));
    expect(e).toMatchObject({ status: 504, code: 'upstream_timeout', retryable: true });
  });

  it('times out while reading a slow body', async () => {
    const slow = (signal: AbortSignal) =>
      new Response(streamOf('{"choices":', { hangAfter: true, signal }));
    const e = await failure(adapter.chat(req, ctx(fakeFetch(slow), { totalTimeoutMs: 30 })));
    expect(e.code).toBe('upstream_timeout');
  });

  it('stops when the client disconnects (not retryable)', async () => {
    const client = new AbortController();
    const p = adapter.chat(req, ctx(fakeFetch(hang), { signal: client.signal }));
    client.abort();
    expect(await failure(p)).toMatchObject({
      status: 499,
      code: 'client_closed',
      retryable: false,
    });
    const already = new AbortController();
    already.abort();
    expect(
      await failure(adapter.chat(req, ctx(fakeFetch(hang), { signal: already.signal }))),
    ).toMatchObject({ code: 'client_closed' });
  });
});

describe('openai_compat — streaming', () => {
  it('requests usage and yields every chunk, ignoring SSE comments', async () => {
    const captured: Captured[] = [];
    const chunks = await collect(
      await adapter.chatStream(
        req,
        ctx(fakeFetch(() => sse(streamOf(fixture('stream.sse'))), captured)),
      ),
    );
    expect(captured[0]?.body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      model: 'org/Upstream-Model',
    });
    expect(captured[0]?.init.headers).toMatchObject({ accept: 'text/event-stream' });
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('Hello!');
    expect(chunks.at(-1)?.usage).toEqual({
      prompt_tokens: 12,
      completion_tokens: 3,
      total_tokens: 15,
    });
    expect(chunks).toHaveLength(5);
  });

  it('streams tool call deltas', async () => {
    const chunks = await collect(
      await adapter.chatStream(
        req,
        ctx(fakeFetch(() => sse(streamOf(fixture('stream-tool-call.sse'))))),
      ),
    );
    const args = chunks
      .flatMap((c) => c.choices[0]?.delta.tool_calls ?? [])
      .map((t) => t.function?.arguments ?? '')
      .join('');
    expect(JSON.parse(args)).toEqual({ city: 'Paris' });
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0]?.finish_reason).toBe(
      'tool_calls',
    );
  });

  it('rejects before streaming on an HTTP error', async () => {
    const e = await failure(
      adapter.chatStream(req, ctx(fakeFetch(() => json(fixture('error-429.json'), 429)))),
    );
    expect(e).toMatchObject({ status: 429, retryable: true });
  });

  it('surfaces an error event mid-stream after earlier chunks', async () => {
    const it = await adapter.chatStream(
      req,
      ctx(fakeFetch(() => sse(streamOf(fixture('stream-midway-error.sse'))))),
    );
    const seen: string[] = [];
    const e = await failure(
      (async () => {
        for await (const c of it) seen.push(c.choices[0]?.delta.content ?? '');
      })(),
    );
    expect(seen).toEqual(['Par']);
    expect(e).toMatchObject({ code: 'upstream_error', retryable: true });
  });

  it('rejects malformed events and chunks', async () => {
    const bad = (text: string) =>
      adapter.chatStream(req, ctx(fakeFetch(() => sse(streamOf(text)))));
    expect(await failure(bad('data: {oops\n\n').then(collect))).toMatchObject({
      code: 'upstream_bad_response',
    });
    expect(await failure(bad('data: {"id":"x"}\n\n').then(collect))).toMatchObject({
      code: 'upstream_bad_response',
    });
    expect(
      await failure(bad('data: {"error":{"message":"bad","code":"oops"}}\n\n').then(collect)),
    ).toMatchObject({ status: 502 });
    expect(
      await failure(bad('data: {"error":{"message":"slow down","code":429}}\n\n').then(collect)),
    ).toMatchObject({ status: 429 });
  });

  it('treats a stream that closes without [DONE] as truncated', async () => {
    const cut = fixture('stream.sse').replace('data: [DONE]', '');
    const it = await adapter.chatStream(req, ctx(fakeFetch(() => sse(streamOf(cut)))));
    expect(await failure(collect(it))).toMatchObject({ code: 'upstream_bad_response' });
  });

  it('rejects a response without a body', async () => {
    const e = await failure(adapter.chatStream(req, ctx(fakeFetch(() => new Response(null)))));
    expect(e.code).toBe('upstream_bad_response');
  });

  it('times out waiting for the first chunk, and when idle between chunks', async () => {
    const silent = (signal: AbortSignal) => sse(streamOf('', { hangAfter: true, signal }));
    const first = await adapter.chatStream(
      req,
      ctx(fakeFetch(silent), { firstTokenTimeoutMs: 20 }),
    );
    expect(await failure(collect(first))).toMatchObject({ code: 'upstream_timeout' });

    const oneChunk = fixture('stream.sse').split('\n\n').slice(0, 2).join('\n\n') + '\n\n';
    const idle = await adapter.chatStream(
      req,
      ctx(
        fakeFetch((signal) => sse(streamOf(oneChunk, { hangAfter: true, signal }))),
        { idleTimeoutMs: 20 },
      ),
    );
    const got: unknown[] = [];
    const e = await failure(
      (async () => {
        for await (const c of idle) got.push(c);
      })(),
    );
    expect(got).toHaveLength(1);
    expect(e.code).toBe('upstream_timeout');
  });

  it('times out before headers arrive', async () => {
    expect(
      await failure(adapter.chatStream(req, ctx(fakeFetch(hang), { firstTokenTimeoutMs: 20 }))),
    ).toMatchObject({ code: 'upstream_timeout' });
  });

  it('cancels the upstream when the consumer stops early', async () => {
    let cancelled = false;
    const it = await adapter.chatStream(
      req,
      ctx(
        fakeFetch((signal) =>
          sse(
            streamOf(fixture('stream.sse'), {
              hangAfter: true,
              signal,
              onCancel: () => {
                cancelled = true;
              },
            }),
          ),
        ),
      ),
    );
    for await (const c of it) {
      expect(c.object).toBe('chat.completion.chunk');
      break;
    }
    expect(cancelled).toBe(true);
  });
});

describe('openai_compat — models and helpers', () => {
  it('lists upstream models', async () => {
    const captured: Captured[] = [];
    const models = await adapter.listModels?.(
      ctx(fakeFetch(() => json('{"data":[{"id":"a"},{"id":"b"},{"nope":1}]}'), captured)),
    );
    expect(models).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(captured[0]?.url).toBe('https://upstream.test/v1/models');
    expect(
      await failure(
        adapter.listModels?.(ctx(fakeFetch(() => json('{}', 500)))) ?? Promise.resolve(),
      ),
    ).toMatchObject({ retryable: true });
    const boom = (() => Promise.reject(new TypeError('x'))) as unknown as typeof fetch;
    expect(await failure(adapter.listModels?.(ctx(boom)) ?? Promise.resolve())).toMatchObject({
      code: 'upstream_unreachable',
    });
    expect(await adapter.listModels?.(ctx(fakeFetch(() => json('{}'))))).toEqual([]);
  });

  it('maps unknown errors and scrubs secrets', () => {
    expect(adapter.mapError(new Error('x'))).toMatchObject({ code: 'upstream_unreachable' });
    expect(scrub('key sk-abcdef123456 and Bearer xyz and ' + 'a'.repeat(40))).toBe(
      'key [redacted] and [redacted] and [redacted]',
    );
    expect(scrub('ab '.repeat(300))).toHaveLength(500);
  });

  it('exposes adapters by kind', () => {
    expect(getAdapter('openai_compat')).toBe(adapter);
    expect(getAdapter('anthropic')?.kind).toBe('anthropic');
  });
});
