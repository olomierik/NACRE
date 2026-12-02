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
import { buildGeminiBody, decodeCallId, encodeCallId, geminiAdapter as adapter } from './gemini.js';
import type { UpstreamCtx } from './types.js';

const base: ChatCompletionRequest = {
  model: 'google/gemini',
  messages: [{ role: 'user', content: 'Hello' }],
};

function ctx(f: typeof fetch, extra: Partial<UpstreamCtx> = {}): UpstreamCtx {
  return {
    baseUrl: 'https://gemini.test/v1beta/',
    apiKey: 'AIza-PLATFORM-SECRET',
    upstreamModelName: 'gemini-test-flash',
    firstTokenTimeoutMs: 1_000,
    fetch: f,
    ...extra,
  };
}
const c0 = ctx(fakeFetch(hang));

describe('tool call ids', () => {
  it('round-trip name, id and thought signature', () => {
    const id = encodeCallId({ name: 'get_weather', id: 'fc_1', thoughtSignature: 'c2ln' });
    expect(id.startsWith('call_g1_')).toBe(true);
    expect(decodeCallId(id)).toEqual({ name: 'get_weather', id: 'fc_1', thoughtSignature: 'c2ln' });
    expect(decodeCallId(encodeCallId({ name: 'f' }))).toEqual({ name: 'f' });
    expect(decodeCallId('call_abc')).toBeNull();
    expect(decodeCallId('call_g1_!!!')).toBeNull();
    expect(decodeCallId(`call_g1_${Buffer.from('{"x":1}').toString('base64url')}`)).toBeNull();
  });
});

describe('buildGeminiBody — request mapping', () => {
  it('maps system, images, tool history (with signatures), tools and generation config', () => {
    const signed = encodeCallId({ name: 'get_weather', thoughtSignature: 'c2lnLWNhbGwtMQ==' });
    const body = buildGeminiBody(
      {
        model: 'x',
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'developer', content: 'Metric units.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Weather?' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBOR=' } },
            ],
          },
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: signed,
                type: 'function',
                function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
              },
              {
                id: 'call_from_elsewhere',
                type: 'function',
                function: { name: 'get_time', arguments: '' },
              },
            ],
          },
          { role: 'tool', tool_call_id: signed, content: '{"tempC":18}' },
          { role: 'tool', tool_call_id: 'call_from_elsewhere', content: '14:00' },
          { role: 'user', content: 'Thanks' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_weather',
              description: 'Weather',
              parameters: { type: 'object' },
            },
          },
          { type: 'function', function: { name: 'get_time' } },
        ],
        tool_choice: { type: 'function', function: { name: 'get_weather' } },
        temperature: 0.3,
        top_p: 0.9,
        max_tokens: 500,
        stop: ['END'],
        seed: 7,
        presence_penalty: 0.1,
        frequency_penalty: 0.2,
        reasoning_effort: 'low',
        user: 'dropped',
        logit_bias: { a: 1 },
      },
      c0,
    );
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'Be brief.\n\nMetric units.' }] },
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Weather?' }, { inlineData: { mimeType: 'image/png', data: 'iVBOR=' } }],
        },
        {
          role: 'model',
          parts: [
            {
              functionCall: { name: 'get_weather', args: { city: 'Paris' } },
              thoughtSignature: 'c2lnLWNhbGwtMQ==',
            },
            { functionCall: { name: 'get_time', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            { functionResponse: { name: 'get_weather', response: { tempC: 18 } } },
            { functionResponse: { name: 'get_time', response: { result: '14:00' } } },
            { text: 'Thanks' },
          ],
        },
      ],
      tools: [
        {
          functionDeclarations: [
            {
              name: 'get_weather',
              description: 'Weather',
              parametersJsonSchema: { type: 'object' },
            },
            { name: 'get_time' },
          ],
        },
      ],
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['get_weather'] } },
      generationConfig: {
        maxOutputTokens: 500,
        temperature: 0.3,
        topP: 0.9,
        stopSequences: ['END'],
        seed: 7,
        presencePenalty: 0.1,
        frequencyPenalty: 0.2,
        thinkingConfig: { thinkingLevel: 'LOW' },
      },
    });
  });

  it('maps tool_choice modes and JSON modes', () => {
    const tc = (c: ChatCompletionRequest['tool_choice']) =>
      buildGeminiBody({ ...base, tool_choice: c }, c0).toolConfig;
    expect(tc('auto')).toEqual({ functionCallingConfig: { mode: 'AUTO' } });
    expect(tc('none')).toEqual({ functionCallingConfig: { mode: 'NONE' } });
    expect(tc('required')).toEqual({ functionCallingConfig: { mode: 'ANY' } });
    expect(
      buildGeminiBody({ ...base, response_format: { type: 'json_object' } }, c0).generationConfig,
    ).toEqual({ responseMimeType: 'application/json' });
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    expect(
      buildGeminiBody(
        { ...base, response_format: { type: 'json_schema', json_schema: { name: 's', schema } } },
        c0,
      ).generationConfig,
    ).toEqual({
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    });
    expect(
      buildGeminiBody(
        { ...base, response_format: { type: 'json_schema', json_schema: { name: 's' } } },
        c0,
      ).generationConfig,
    ).toEqual({ responseMimeType: 'application/json' });
    expect(buildGeminiBody({ ...base, reasoning_effort: 'max' }, c0).generationConfig).toEqual({
      thinkingConfig: { thinkingLevel: 'XHIGH' },
    });
    expect(buildGeminiBody(base, c0)).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
    });
  });

  it('strips provider-unsupported params', () => {
    const body = buildGeminiBody(
      { ...base, seed: 1, temperature: 0.5 },
      { ...c0, unsupportedParams: ['seed'] },
    );
    expect(body.generationConfig).toEqual({ temperature: 0.5 });
  });

  it('rejects remote image URLs, bad tool arguments and orphan tool results', () => {
    const run = (messages: ChatCompletionRequest['messages']) => () =>
      buildGeminiBody({ model: 'x', messages }, c0);
    expect(
      run([
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/y.png' } }] },
      ]),
    ).toThrow(/base64 data URLs/);
    expect(
      run([
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: 'nope' } }],
        },
      ]),
    ).toThrow(/JSON object/);
    expect(run([{ role: 'tool', tool_call_id: 'unknown', content: 'x' }])).toThrow(
      /No assistant tool call/,
    );
  });
});

describe('gemini — non-streaming', () => {
  it('calls generateContent with the API key header and maps the response', async () => {
    const captured: Captured[] = [];
    const res = await adapter.chat(
      base,
      ctx(fakeFetch(() => json(fixture('gemini/response.json')), captured)),
    );
    expect(captured[0]?.url).toBe(
      'https://gemini.test/v1beta/models/gemini-test-flash:generateContent',
    );
    expect(captured[0]?.headers.get('x-goog-api-key')).toBe('AIza-PLATFORM-SECRET');
    expect(captured[0]?.url).not.toContain('key=');
    expect(res).toMatchObject({
      id: 'resp_gem_123',
      model: 'gemini-test-flash',
      choices: [
        {
          message: { role: 'assistant', content: 'Hello! How can I help?' },
          finish_reason: 'stop',
        },
      ],
      // Thinking tokens count as output.
      usage: {
        prompt_tokens: 12,
        completion_tokens: 27,
        total_tokens: 39,
        prompt_tokens_details: { cached_tokens: 4 },
        completion_tokens_details: { reasoning_tokens: 20 },
      },
    });
    expect(JSON.stringify(res)).not.toContain('Planning a short greeting');
  });

  it('maps function calls, packing signatures into ids', async () => {
    const res = await adapter.chat(
      base,
      ctx(fakeFetch(() => json(fixture('gemini/response-function-call.json')))),
    );
    const calls = res.choices[0]?.message.tool_calls ?? [];
    expect(res.choices[0]?.finish_reason).toBe('tool_calls');
    expect(res.choices[0]?.message.content).toBeNull();
    expect(calls.map((c) => [c.function.name, c.function.arguments])).toEqual([
      ['get_weather', '{"city":"Paris"}'],
      ['get_time', '{}'],
    ]);
    expect(decodeCallId(calls[0]?.id ?? '')).toEqual({
      name: 'get_weather',
      thoughtSignature: 'c2lnLWNhbGwtMQ==',
    });
    expect(res.usage?.prompt_tokens).toBe(45);
  });

  it('maps a blocked prompt and filtered finish reasons to content_filter', async () => {
    const blocked = await adapter.chat(
      base,
      ctx(fakeFetch(() => json(fixture('gemini/response-blocked.json')))),
    );
    expect(blocked.choices[0]).toMatchObject({
      finish_reason: 'content_filter',
      message: { content: '' },
    });
    const safety = await adapter.chat(
      base,
      ctx(
        fakeFetch(() =>
          json('{"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":"SAFETY"}]}'),
        ),
      ),
    );
    expect(safety.choices[0]?.finish_reason).toBe('content_filter');
    const length = await adapter.chat(
      base,
      ctx(
        fakeFetch(() =>
          json('{"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":"MAX_TOKENS"}]}'),
        ),
      ),
    );
    expect(length.choices[0]?.finish_reason).toBe('length');
    const empty = await adapter.chat(base, ctx(fakeFetch(() => json('{}'))));
    expect(empty.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: '' } });
    expect(empty.model).toBe('gemini-test-flash');
  });

  it.each([
    ['gemini/error-400.json', 400, 400, 'upstream_bad_request', false],
    ['gemini/error-403.json', 403, 502, 'upstream_auth_failed', true],
    ['gemini/error-503.json', 503, 502, 'upstream_error', true],
    ['gemini/error-503.json', 429, 429, 'upstream_rate_limited', true],
  ])('maps %s (HTTP %i) → %i %s', async (file, status, mapped, code, retryable) => {
    const e = await failure(adapter.chat(base, ctx(fakeFetch(() => json(fixture(file), status)))));
    expect(e).toMatchObject({ status: mapped, code, retryable });
    expect(JSON.stringify(e)).not.toContain('AIzaSy');
  });

  it('handles bad bodies, network failure, timeouts and disconnects', async () => {
    expect(await failure(adapter.chat(base, ctx(fakeFetch(() => json('<html>')))))).toMatchObject({
      code: 'upstream_bad_response',
    });
    expect(
      await failure(adapter.chat(base, ctx(fakeFetch(() => json('{"candidates":"nope"}'))))),
    ).toMatchObject({ code: 'upstream_bad_response' });
    const boom = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    expect(await failure(adapter.chat(base, ctx(boom)))).toMatchObject({
      code: 'upstream_unreachable',
    });
    expect(
      await failure(adapter.chat(base, ctx(fakeFetch(hang), { totalTimeoutMs: 20 }))),
    ).toMatchObject({ code: 'upstream_timeout' });
    const slow = (signal: AbortSignal) =>
      new Response(streamOf('{"candidates":', { hangAfter: true, signal }));
    expect(
      await failure(adapter.chat(base, ctx(fakeFetch(slow), { totalTimeoutMs: 20 }))),
    ).toMatchObject({ code: 'upstream_timeout' });
    const client = new AbortController();
    const p = adapter.chat(base, ctx(fakeFetch(hang), { signal: client.signal }));
    client.abort();
    expect(await failure(p)).toMatchObject({ code: 'client_closed' });
  });
});

describe('gemini — streaming', () => {
  const stream = (file: string) =>
    adapter.chatStream(base, ctx(fakeFetch((signal) => sse(streamOf(fixture(file), { signal })))));

  it('streams text, skipping thoughts, then finish and usage', async () => {
    const captured: Captured[] = [];
    const chunks = await collect(
      await adapter.chatStream(
        base,
        ctx(
          fakeFetch((signal) => sse(streamOf(fixture('gemini/stream.sse'), { signal })), captured),
        ),
      ),
    );
    expect(captured[0]?.url).toBe(
      'https://gemini.test/v1beta/models/gemini-test-flash:streamGenerateContent?alt=sse',
    );
    expect(chunks[0]?.choices[0]?.delta).toEqual({ role: 'assistant', content: '' });
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('Hello!');
    expect(JSON.stringify(chunks)).not.toContain('Thinking about it');
    expect(chunks.at(-2)?.choices[0]?.finish_reason).toBe('stop');
    expect(chunks.at(-1)).toMatchObject({
      id: 'resp_stream_1',
      choices: [],
      usage: { prompt_tokens: 12, completion_tokens: 11 },
    });
  });

  it('streams whole function calls with signed ids', async () => {
    const chunks = await collect(await stream('gemini/stream-function-call.sse'));
    const calls = chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? []);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      index: 0,
      type: 'function',
      function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
    });
    expect(decodeCallId(calls[0]?.id ?? '')?.thoughtSignature).toBe('c2lnLXN0cmVhbQ==');
    expect(chunks.at(-2)?.choices[0]?.finish_reason).toBe('tool_calls');
  });

  it('treats a stream without a finish reason as truncated', async () => {
    const it = await stream('gemini/stream-truncated.sse');
    const seen: string[] = [];
    const e = await failure(
      (async () => {
        for await (const c of it) seen.push(c.choices[0]?.delta.content ?? '');
      })(),
    );
    expect(seen.join('')).toBe('Par');
    expect(e.code).toBe('upstream_bad_response');
  });

  it('handles blocked prompts, error events and malformed events', async () => {
    const blocked = await collect(
      await adapter.chatStream(
        base,
        ctx(
          fakeFetch(() =>
            sse(
              streamOf(
                `data: ${fixture('gemini/response-blocked.json').replace(/\n\s*/g, '')}\n\n`,
              ),
            ),
          ),
        ),
      ),
    );
    expect(blocked.at(-2)?.choices[0]?.finish_reason).toBe('content_filter');
    const bad = (text: string) =>
      adapter.chatStream(base, ctx(fakeFetch(() => sse(streamOf(text))))).then(collect);
    expect(
      await failure(bad('data: {"error":{"code":503,"message":"overloaded"}}\n\n')),
    ).toMatchObject({ retryable: true, status: 502 });
    expect(await failure(bad('data: {"error":{"code":"x","message":"?"}}\n\n'))).toMatchObject({
      status: 502,
    });
    expect(await failure(bad('data: {oops\n\n'))).toMatchObject({ code: 'upstream_bad_response' });
    expect(await failure(bad('data: {"candidates":"nope"}\n\n'))).toMatchObject({
      code: 'upstream_bad_response',
    });
  });

  it('rejects before streaming on HTTP errors, empty bodies and first-token timeouts', async () => {
    expect(
      await failure(
        adapter.chatStream(base, ctx(fakeFetch(() => json(fixture('gemini/error-503.json'), 503)))),
      ),
    ).toMatchObject({ retryable: true });
    expect(
      await failure(adapter.chatStream(base, ctx(fakeFetch(() => new Response(null))))),
    ).toMatchObject({ code: 'upstream_bad_response' });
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

  it('cancels the upstream when the consumer stops early', async () => {
    let cancelled = false;
    const it = await adapter.chatStream(
      base,
      ctx(
        fakeFetch((signal) =>
          sse(
            streamOf(fixture('gemini/stream.sse'), {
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

describe('gemini — models', () => {
  it('lists models without the models/ prefix', async () => {
    const captured: Captured[] = [];
    const models = await adapter.listModels?.(
      ctx(
        fakeFetch(() => json('{"models":[{"name":"models/gemini-test-flash"},{"x":1}]}'), captured),
      ),
    );
    expect(models).toEqual([{ id: 'gemini-test-flash' }]);
    expect(captured[0]?.url).toBe('https://gemini.test/v1beta/models');
    expect(await adapter.listModels?.(ctx(fakeFetch(() => json('{}'))))).toEqual([]);
    expect(
      await failure(
        adapter.listModels?.(ctx(fakeFetch(() => json(fixture('gemini/error-403.json'), 403)))) ??
          Promise.resolve(),
      ),
    ).toMatchObject({ code: 'upstream_auth_failed' });
  });
});
