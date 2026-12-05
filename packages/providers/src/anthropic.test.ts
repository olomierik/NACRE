import type { ChatCompletionRequest } from '@nacre/shared';
import { describe, expect, it } from 'vitest';
import {
  collect,
  fakeFetch,
  failure,
  fixture,
  hang,
  json,
  sse,
  streamOf,
  type Captured,
} from '../test/helpers.js';
import {
  anthropicAdapter as adapter,
  buildClaudeBody,
  JSON_OBJECT_INSTRUCTION,
} from './anthropic.js';
import type { UpstreamCtx } from './types.js';

const base: ChatCompletionRequest = {
  model: 'anthropic/claude',
  messages: [{ role: 'user', content: 'Hello' }],
};

function ctx(f: typeof fetch, extra: Partial<UpstreamCtx> = {}): UpstreamCtx {
  return {
    baseUrl: 'https://claude.test',
    apiKey: 'sk-ant-PLATFORM-SECRET',
    upstreamModelName: 'claude-opus-5-5',
    maxOutputTokens: 128_000,
    firstTokenTimeoutMs: 1_000,
    fetch: f,
    ...extra,
  };
}
const c0 = ctx(fakeFetch(hang));

describe('buildClaudeBody — request mapping', () => {
  it('maps system/developer messages, images, tool history and tools', () => {
    const body = buildClaudeBody(
      {
        model: 'x',
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'developer', content: [{ type: 'text', text: 'Use metric units.' }] },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Weather here?' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
              { type: 'image_url', image_url: { url: 'https://example.com/sky.jpg' } },
            ],
          },
          {
            role: 'assistant',
            content: 'Checking both.',
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
              },
              { id: 'call_2', type: 'function', function: { name: 'get_time', arguments: '' } },
            ],
          },
          { role: 'tool', tool_call_id: 'call_1', content: '18C' },
          { role: 'tool', tool_call_id: 'call_2', content: [{ type: 'text', text: '14:00' }] },
          { role: 'user', content: 'Thanks' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_weather',
              description: 'Weather',
              parameters: { type: 'object', properties: { city: { type: 'string' } } },
              strict: true,
            },
          },
          { type: 'function', function: { name: 'get_time' } },
        ],
        stop: 'END',
        user: 'end-user-42',
      },
      c0,
      false,
    );
    expect(body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 16_000,
      system: 'Be brief.\n\nUse metric units.',
      stop_sequences: ['END'],
      metadata: { user_id: 'end-user-42' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Weather here?' },
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
            },
            { type: 'image', source: { type: 'url', url: 'https://example.com/sky.jpg' } },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking both.' },
            { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'Paris' } },
            { type: 'tool_use', id: 'call_2', name: 'get_time', input: {} },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'call_1', content: '18C' },
            { type: 'tool_result', tool_use_id: 'call_2', content: '14:00' },
          ],
        },
        { role: 'user', content: 'Thanks' },
      ],
      tools: [
        {
          name: 'get_weather',
          description: 'Weather',
          input_schema: { type: 'object', properties: { city: { type: 'string' } } },
          strict: true,
        },
        { name: 'get_time', input_schema: { type: 'object', properties: {} } },
      ],
    });
  });

  it('drops sampling and other unsupported params (API version 2026-10-21)', () => {
    const body = buildClaudeBody(
      {
        ...base,
        temperature: 0.2,
        top_p: 0.9,
        presence_penalty: 1,
        frequency_penalty: 1,
        seed: 7,
        logprobs: true,
        logit_bias: { a: 1 },
      },
      c0,
      false,
    );
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model']);
  });

  it('maps tool_choice and parallel_tool_calls', () => {
    const t = { tools: [{ type: 'function' as const, function: { name: 'f' } }] };
    const tc = (extra: Partial<ChatCompletionRequest>) =>
      buildClaudeBody({ ...base, ...t, ...extra }, c0, false).tool_choice;
    expect(tc({})).toBeUndefined();
    expect(tc({ tool_choice: 'auto' })).toEqual({ type: 'auto' });
    expect(tc({ tool_choice: 'none' })).toEqual({ type: 'none' });
    expect(tc({ tool_choice: 'required' })).toEqual({ type: 'any' });
    expect(tc({ tool_choice: { type: 'function', function: { name: 'f' } } })).toEqual({
      type: 'tool',
      name: 'f',
    });
    expect(tc({ parallel_tool_calls: false })).toEqual({
      type: 'auto',
      disable_parallel_tool_use: true,
    });
    expect(tc({ tool_choice: 'required', parallel_tool_calls: false })).toEqual({
      type: 'any',
      disable_parallel_tool_use: true,
    });
  });

  it('maps JSON modes and reasoning effort', () => {
    const schema = {
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
      additionalProperties: false,
    };
    expect(
      buildClaudeBody(
        { ...base, response_format: { type: 'json_schema', json_schema: { name: 's', schema } } },
        c0,
        false,
      ).output_config,
    ).toEqual({
      format: { type: 'json_schema', schema },
    });
    const jsonObject = buildClaudeBody(
      {
        ...base,
        messages: [{ role: 'system', content: 'Hi.' }, ...base.messages],
        response_format: { type: 'json_object' },
      },
      c0,
      false,
    );
    expect(jsonObject.system).toBe(`Hi.\n\n${JSON_OBJECT_INSTRUCTION}`);
    expect(jsonObject.output_config).toBeUndefined();
    expect(
      buildClaudeBody({ ...base, reasoning_effort: 'minimal' }, c0, false).output_config,
    ).toEqual({ effort: 'low' });
    expect(
      buildClaudeBody({ ...base, reasoning_effort: 'xhigh' }, c0, false).output_config,
    ).toEqual({ effort: 'xhigh' });
  });

  it('chooses max_tokens: explicit, else 16K/64K capped at the model limit', () => {
    expect(buildClaudeBody({ ...base, max_tokens: 100 }, c0, false).max_tokens).toBe(100);
    expect(
      buildClaudeBody({ ...base, max_tokens: 100, max_completion_tokens: 200 }, c0, false)
        .max_tokens,
    ).toBe(200);
    expect(buildClaudeBody(base, c0, true).max_tokens).toBe(64_000);
    expect(buildClaudeBody(base, { ...c0, maxOutputTokens: 8_000 }, true).max_tokens).toBe(8_000);
    const { maxOutputTokens: _unused, ...noLimit } = c0;
    expect(buildClaudeBody(base, noLimit, false).max_tokens).toBe(16_000);
  });

  it('rejects unsupported images and non-JSON tool arguments as client errors', () => {
    const img = (url: string) => () =>
      buildClaudeBody(
        {
          model: 'x',
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }],
        },
        c0,
        false,
      );
    expect(img('data:image/bmp;base64,AA')).toThrow(/Unsupported image type/);
    expect(img('ftp://x/y.png')).toThrow(/https URL/);
    expect(() =>
      buildClaudeBody(
        {
          model: 'x',
          messages: [
            {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'c', type: 'function', function: { name: 'f', arguments: '[1]' } },
              ],
            },
          ],
        },
        c0,
        false,
      ),
    ).toThrow(/JSON object/);
  });

  it('skips empty assistant turns and strips provider-unsupported params', () => {
    const body = buildClaudeBody(
      {
        model: 'x',
        user: 'u',
        messages: [
          { role: 'user', content: 'a' },
          { role: 'assistant', content: '' },
          { role: 'user', content: 'b' },
        ],
      },
      { ...c0, unsupportedParams: ['metadata'] },
      false,
    );
    expect(body.messages.map((m) => m.role)).toEqual(['user', 'user']);
    expect(body).not.toHaveProperty('metadata');
  });
});

describe('anthropic — non-streaming', () => {
  it('calls the Messages API through the SDK and maps the response', async () => {
    const captured: Captured[] = [];
    const res = await adapter.chat(
      base,
      ctx(fakeFetch(() => json(fixture('anthropic/message.json')), captured)),
    );
    const call = captured[0];
    expect(call?.url).toBe('https://claude.test/v1/messages');
    expect(call?.headers.get('anthropic-version')).toBe('2026-10-21');
    const auth =
      call?.headers.get('authorization') ?? `x-api-key ${call?.headers.get('x-api-key') ?? ''}`;
    expect(auth).toContain('sk-ant-PLATFORM-SECRET');
    expect(call?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16_000,
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(res.object).toBe('chat.completion');
    expect(res.choices[0]).toMatchObject({
      message: { role: 'assistant', content: 'Hi! My name is Claude.' },
      finish_reason: 'stop',
    });
    // Prompt tokens = uncached + cache writes + cache reads (Create Message docs).
    expect(res.usage).toEqual({
      prompt_tokens: 6197,
      completion_tokens: 503,
      total_tokens: 6700,
      prompt_tokens_details: { cached_tokens: 2051 },
    });
  });

  it('maps tool use and refusals', async () => {
    const tool = await adapter.chat(
      base,
      ctx(fakeFetch(() => json(fixture('anthropic/message-tool-use.json')))),
    );
    expect(tool.choices[0]?.finish_reason).toBe('tool_calls');
    expect(tool.choices[0]?.message.content).toBe("I'll check the weather.");
    expect(tool.choices[0]?.message.tool_calls).toEqual([
      {
        id: 'toolu_01A09q90qw90lq917835lq9',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"location":"San Francisco, CA"}' },
      },
    ]);
    const refusal = await adapter.chat(
      base,
      ctx(fakeFetch(() => json(fixture('anthropic/message-refusal.json')))),
    );
    expect(refusal.choices[0]).toMatchObject({
      finish_reason: 'content_filter',
      message: { content: '' },
    });
  });

  it.each([
    ['anthropic/error-400.json', 400, 400, 'upstream_bad_request', false],
    ['anthropic/error-401.json', 401, 502, 'upstream_auth_failed', true],
    ['anthropic/error-529.json', 529, 502, 'upstream_error', true],
    ['anthropic/error-529.json', 429, 429, 'upstream_rate_limited', true],
    ['anthropic/error-400.json', 413, 400, 'request_too_large', false],
  ])('maps %s (HTTP %i) → %i %s', async (file, status, mapped, code, retryable) => {
    const e = await failure(adapter.chat(base, ctx(fakeFetch(() => json(fixture(file), status)))));
    expect(e).toMatchObject({ status: mapped, code, retryable });
    expect(JSON.stringify(e)).not.toContain('sk-ant-api03');
  });

  it('forwards the upstream 400 message (e.g. forced tool use unsupported)', async () => {
    const e = await failure(
      adapter.chat(base, ctx(fakeFetch(() => json(fixture('anthropic/error-400.json'), 400)))),
    );
    expect(e.message).toContain('tool_choice');
  });

  it('handles network failure, timeouts and client disconnects', async () => {
    const boom = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    expect(await failure(adapter.chat(base, ctx(boom)))).toMatchObject({
      code: 'upstream_unreachable',
      retryable: true,
    });
    expect(
      await failure(adapter.chat(base, ctx(fakeFetch(hang), { totalTimeoutMs: 20 }))),
    ).toMatchObject({ code: 'upstream_timeout' });
    const client = new AbortController();
    const p = adapter.chat(base, ctx(fakeFetch(hang), { signal: client.signal }));
    client.abort();
    expect(await failure(p)).toMatchObject({ code: 'client_closed', retryable: false });
  });

  it('rejects a response without content', async () => {
    expect(
      await failure(adapter.chat(base, ctx(fakeFetch(() => json('{"id":"x","type":"message"}'))))),
    ).toMatchObject({ code: 'upstream_bad_response' });
  });
});

describe('anthropic — streaming', () => {
  const stream = (file: string, extra: Partial<UpstreamCtx> = {}) =>
    adapter
      .chatStream(
        base,
        ctx(
          fakeFetch((signal) => sse(streamOf(fixture(file), { signal }))),
          extra,
        ),
      )
      .then(collect);

  it('translates the documented basic stream', async () => {
    const chunks = await stream('anthropic/stream.sse');
    expect(chunks[0]?.choices[0]?.delta).toEqual({ role: 'assistant', content: '' });
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('Hello!');
    expect(chunks.at(-2)?.choices[0]?.finish_reason).toBe('stop');
    expect(chunks.at(-1)).toMatchObject({
      choices: [],
      usage: { prompt_tokens: 25, completion_tokens: 15, total_tokens: 40 },
    });
    expect(new Set(chunks.map((c) => c.id))).toEqual(
      new Set(['msg_1nZdL29xx5MUA1yADyHTEsnR8uuvGzszyY']),
    );
  });

  it('translates the documented tool-use stream', async () => {
    const chunks = await stream('anthropic/stream-tool-use.sse');
    const text = chunks.map((c) => c.choices[0]?.delta.content ?? '').join('');
    expect(text).toBe("Okay, let's check the weather for San Francisco, CA:");
    const calls = chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? []);
    expect(calls[0]).toEqual({
      index: 0,
      id: 'toolu_01T1x1fJ34qAmk2tNTrN7Up6',
      type: 'function',
      function: { name: 'get_weather', arguments: '' },
    });
    expect(JSON.parse(calls.map((t) => t.function?.arguments ?? '').join(''))).toEqual({
      location: 'San Francisco, CA',
    });
    expect(chunks.at(-2)?.choices[0]?.finish_reason).toBe('tool_calls');
  });

  it('drops thinking from the documented thinking stream', async () => {
    const chunks = await stream('anthropic/stream-thinking.sse');
    const text = chunks.map((c) => c.choices[0]?.delta.content ?? '').join('');
    expect(text.length).toBeGreaterThan(0);
    expect(JSON.stringify(chunks)).not.toContain('thinking_delta');
    expect(JSON.stringify(chunks)).not.toContain('signature');
  });

  it('turns an in-stream error event into a retryable error after earlier chunks', async () => {
    const it = await adapter.chatStream(
      base,
      ctx(fakeFetch((signal) => sse(streamOf(fixture('anthropic/stream-error.sse'), { signal })))),
    );
    const seen: string[] = [];
    const e = await failure(
      (async () => {
        for await (const c of it) seen.push(c.choices[0]?.delta.content ?? '');
      })(),
    );
    expect(seen.join('')).toBe('Par');
    expect(e).toMatchObject({ status: 502, retryable: true });
  });

  it('rejects before streaming on HTTP errors and first-token timeouts', async () => {
    expect(
      await failure(
        adapter.chatStream(
          base,
          ctx(fakeFetch(() => json(fixture('anthropic/error-529.json'), 529))),
        ),
      ),
    ).toMatchObject({ retryable: true });
    expect(
      await failure(adapter.chatStream(base, ctx(fakeFetch(hang), { firstTokenTimeoutMs: 20 }))),
    ).toMatchObject({ code: 'upstream_timeout' });
    const silent = await adapter.chatStream(
      base,
      ctx(
        fakeFetch((signal) => sse(streamOf('', { hangAfter: true, signal }))),
        { firstTokenTimeoutMs: 20 },
      ),
    );
    expect(await failure(collect(silent))).toMatchObject({ code: 'upstream_timeout' });
  });

  it('times out when idle after the first event', async () => {
    const first = fixture('anthropic/stream.sse').split('\n\n').slice(0, 1).join('\n\n') + '\n\n';
    const it = await adapter.chatStream(
      base,
      ctx(
        fakeFetch((signal) => sse(streamOf(first, { hangAfter: true, signal }))),
        { idleTimeoutMs: 20 },
      ),
    );
    const got: unknown[] = [];
    const e = await failure(
      (async () => {
        for await (const c of it) got.push(c);
      })(),
    );
    expect(got).toHaveLength(1);
    expect(e.code).toBe('upstream_timeout');
  });

  it('cancels the upstream when the consumer stops early', async () => {
    let cancelled = false;
    const it = await adapter.chatStream(
      base,
      ctx(
        fakeFetch((signal) =>
          sse(
            streamOf(fixture('anthropic/stream.sse'), {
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

describe('anthropic — models', () => {
  it('lists models', async () => {
    const captured: Captured[] = [];
    const page =
      '{"data":[{"id":"claude-opus-5-5","type":"model","display_name":"Claude Opus 5.5","created_at":"2026-01-01T00:00:00Z"}],"has_more":false,"first_id":"claude-opus-5-5","last_id":"claude-opus-5-5"}';
    expect(await adapter.listModels?.(ctx(fakeFetch(() => json(page), captured)))).toEqual([
      { id: 'claude-opus-5-5' },
    ]);
    expect(captured[0]?.url).toContain('https://claude.test/v1/models');
    expect(
      await failure(
        adapter.listModels?.(
          ctx(fakeFetch(() => json(fixture('anthropic/error-401.json'), 401))),
        ) ?? Promise.resolve(),
      ),
    ).toMatchObject({ code: 'upstream_auth_failed' });
  });
});
