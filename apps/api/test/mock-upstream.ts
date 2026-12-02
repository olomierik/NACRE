import Fastify from 'fastify';

export type Mode =
  | 'ok'
  | 'fail-500'
  | 'bad-400'
  | 'auth-401'
  | 'hang'
  | 'midstream-error'
  | 'empty-stream'
  | 'slow'
  | 'no-usage';

export interface UpstreamCall {
  provider: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

interface Msg {
  role: string;
  content?: unknown;
}

const USAGE = { input: 11, output: 5 };

function lastUserText(texts: string[]): string {
  return texts.at(-1) ?? 'image';
}

/**
 * Local upstreams for tests, one per wire format, keyed by a provider path segment:
 *   OpenAI-compatible: POST /<provider>/v1/chat/completions
 *   Claude Messages:   POST /<provider>/v1/messages
 *   Gemini:            POST /<provider>/v1beta/models/<model>:(stream)generateContent
 * All return the same echo text, tool call and usage, so one SDK test suite can run
 * against every adapter. Behaviour per provider is switchable at runtime via `mode`.
 */
export async function startMockUpstream() {
  const app = Fastify({ forceCloseConnections: true });
  const calls: UpstreamCall[] = [];
  const mode = new Map<string, Mode>();

  const presented = (req: { headers: Record<string, string | string[] | undefined> }) =>
    String(
      req.headers['x-goog-api-key'] ?? req.headers['x-api-key'] ?? req.headers.authorization ?? '',
    ).replace(/^Bearer /, '');
  /** Keys containing REJECT are refused, like a revoked key at a real provider. */
  const rejected = (
    req: { headers: Record<string, string | string[] | undefined> },
    provider: string,
  ) => presented(req).includes('REJECT') || mode.get(provider) === 'auth-401';

  // Models listing (used to test keys). Same path for OpenAI-compatible and Claude.
  app.get<{ Params: { provider: string } }>('/:provider/v1/models', (req, reply) => {
    calls.push({
      provider: req.params.provider,
      authorization: presented(req),
      body: { path: 'models' },
    });
    if (rejected(req, req.params.provider)) {
      return reply.code(401).send({
        error: {
          message: `Incorrect API key provided: ${presented(req)}`,
          type: 'authentication_error',
        },
      });
    }
    if (mode.get(req.params.provider) === 'fail-500')
      return reply.code(500).send({ error: { message: 'down' } });
    return { object: 'list', data: [{ id: 'upstream-model' }], has_more: false };
  });
  app.get<{ Params: { provider: string } }>('/:provider/v1beta/models', (req, reply) => {
    calls.push({
      provider: req.params.provider,
      authorization: presented(req),
      body: { path: 'models' },
    });
    if (rejected(req, req.params.provider)) {
      return reply.code(403).send({
        error: {
          code: 403,
          message: `API key ${presented(req)} is invalid`,
          status: 'PERMISSION_DENIED',
        },
      });
    }
    return { models: [{ name: 'models/upstream-model' }] };
  });

  app.post<{ Params: { provider: string } }>(
    '/:provider/v1/chat/completions',
    async (req, reply) => {
      const provider = req.params.provider;
      const body = req.body as Record<string, unknown>;
      calls.push({ provider, authorization: req.headers.authorization, body });
      const m = mode.get(provider) ?? 'ok';

      if (m === 'fail-500')
        return reply.code(500).send({ error: { message: 'upstream exploded' } });
      if (m === 'auth-401' || presented(req).includes('REJECT')) {
        return reply.code(401).send({
          error: {
            // Real providers echo part of the presented key; we echo all of it.
            message: `Incorrect API key provided: ${presented(req)}`,
            code: 'invalid_api_key',
          },
        });
      }
      if (m === 'bad-400') {
        return reply
          .code(400)
          .send({ error: { message: "Invalid value for 'temperature'.", param: 'temperature' } });
      }
      if (m === 'hang') return new Promise(() => undefined);
      if (m === 'slow') await new Promise((r) => setTimeout(r, 300));

      const messages = (body.messages ?? []) as Msg[];
      const last = [...messages].reverse().find((x) => x.role === 'user');
      const text = typeof last?.content === 'string' ? last.content : 'image';
      const wantsTools = Array.isArray(body.tools) && body.tools.length > 0;
      const wantsJson =
        (body.response_format as { type?: string } | undefined)?.type?.startsWith('json') ?? false;
      const content = wantsJson
        ? JSON.stringify({ echo: text, provider })
        : `echo(${provider}): ${text}`;
      const usage = {
        prompt_tokens: 11,
        completion_tokens: 5,
        total_tokens: 16,
        prompt_tokens_details: { cached_tokens: 2 },
      };
      const base = { id: 'chatcmpl-upstream', created: 1764650000, model: String(body.model) };
      const toolCall = {
        id: 'call_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
      };

      if (body.stream !== true) {
        return {
          ...base,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: wantsTools
                ? { role: 'assistant', content: null, tool_calls: [toolCall] }
                : { role: 'assistant', content },
              finish_reason: wantsTools ? 'tool_calls' : 'stop',
            },
          ],
          ...(m === 'no-usage' ? {} : { usage }),
        };
      }

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (data: unknown) =>
        res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
      const chunk = (delta: unknown, finish: string | null = null) => ({
        ...base,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason: finish }],
      });
      if (m === 'empty-stream') {
        send('[DONE]');
        res.end();
        return reply;
      }
      res.write(': keep-alive\n\n');
      if (wantsTools) {
        send(
          chunk({
            role: 'assistant',
            content: null,
            tool_calls: [
              { index: 0, ...toolCall, function: { name: 'get_weather', arguments: '' } },
            ],
          }),
        );
        send(chunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":"Paris"}' } }] }));
        send(chunk({}, 'tool_calls'));
      } else {
        send(chunk({ role: 'assistant', content: content.slice(0, 6) }));
        if (m === 'midstream-error') {
          send({ error: { message: 'upstream died mid-stream', code: 500 } });
          res.end();
          return reply;
        }
        send(chunk({ content: content.slice(6) }));
        send(chunk({}, 'stop'));
      }
      if ((body.stream_options as { include_usage?: boolean } | undefined)?.include_usage) {
        send({ ...base, object: 'chat.completion.chunk', choices: [], usage });
      }
      send('[DONE]');
      res.end();
      return reply;
    },
  );

  // ---- Claude Messages API ------------------------------------------------------------
  app.post<{ Params: { provider: string } }>('/:provider/v1/messages', async (req, reply) => {
    const provider = req.params.provider;
    const body = req.body as Record<string, unknown>;
    calls.push({
      provider,
      authorization: req.headers.authorization ?? (req.headers['x-api-key'] as string | undefined),
      body,
    });
    const m = mode.get(provider) ?? 'ok';
    const err = (status: number, type: string, message: string) =>
      reply.code(status).send({ type: 'error', error: { type, message } });
    if (m === 'fail-500') return err(500, 'api_error', 'upstream exploded');
    if (m === 'auth-401' || presented(req).includes('REJECT'))
      return err(401, 'authentication_error', `invalid x-api-key ${presented(req)}`);
    if (m === 'bad-400') return err(400, 'invalid_request_error', 'max_tokens: must be positive');
    if (m === 'hang') return new Promise(() => undefined);

    const messages = (body.messages ?? []) as { role: string; content: unknown }[];
    const texts = messages
      .filter((x) => x.role === 'user')
      .flatMap((x) =>
        typeof x.content === 'string'
          ? [x.content]
          : (x.content as { type: string; text?: string }[])
              .filter((b) => b.type === 'text')
              .map((b) => b.text ?? ''),
      );
    const text = lastUserText(texts);
    const wantsTools = Array.isArray(body.tools) && body.tools.length > 0;
    const wantsJson =
      body.output_config !== undefined ||
      (typeof body.system === 'string' && body.system.includes('JSON object'));
    const content = wantsJson
      ? JSON.stringify({ echo: text, provider })
      : `echo(${provider}): ${text}`;
    const usage = {
      input_tokens: USAGE.input,
      output_tokens: USAGE.output,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    const msgBase = {
      id: 'msg_upstream',
      type: 'message',
      role: 'assistant',
      model: String(body.model),
      stop_sequence: null,
    };

    if (body.stream !== true) {
      return {
        ...msgBase,
        content: wantsTools
          ? [{ type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Paris' } }]
          : [
              { type: 'thinking', thinking: '', signature: 'sig' },
              { type: 'text', text: content },
            ],
        stop_reason: wantsTools ? 'tool_use' : 'end_turn',
        usage,
      };
    }
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    ev('message_start', {
      type: 'message_start',
      message: {
        ...msgBase,
        content: [],
        stop_reason: null,
        usage: { input_tokens: USAGE.input, output_tokens: 1 },
      },
    });
    ev('ping', { type: 'ping' });
    if (wantsTools) {
      ev('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} },
      });
      ev('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"city":' },
      });
      ev('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '"Paris"}' },
      });
    } else {
      ev('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      });
      ev('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: content.slice(0, 6) },
      });
      if (m === 'midstream-error') {
        ev('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
        res.end();
        return reply;
      }
      ev('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: content.slice(6) },
      });
    }
    ev('content_block_stop', { type: 'content_block_stop', index: 0 });
    ev('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: wantsTools ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: USAGE.output },
    });
    ev('message_stop', { type: 'message_stop' });
    res.end();
    return reply;
  });

  // ---- Gemini API ----------------------------------------------------------------------
  app.post<{ Params: { provider: string; '*': string } }>(
    '/:provider/v1beta/models/*',
    async (req, reply) => {
      const provider = req.params.provider;
      const [model, method] = req.params['*'].split(':');
      const body = req.body as Record<string, unknown>;
      calls.push({
        provider,
        authorization: req.headers['x-goog-api-key'] as string | undefined,
        body: { ...body, model },
      });
      const m = mode.get(provider) ?? 'ok';
      const err = (code: number, status: string, message: string) =>
        reply.code(code).send({ error: { code, message, status } });
      if (m === 'fail-500') return err(500, 'INTERNAL', 'upstream exploded');
      if (m === 'auth-401' || presented(req).includes('REJECT'))
        return err(403, 'PERMISSION_DENIED', `API key ${presented(req)} was reported as leaked`);
      if (m === 'bad-400')
        return err(400, 'INVALID_ARGUMENT', 'Invalid value at generation_config.temperature');
      if (m === 'hang') return new Promise(() => undefined);

      const contents = (body.contents ?? []) as { role: string; parts: { text?: string }[] }[];
      const texts = contents
        .filter((c) => c.role === 'user')
        .flatMap((c) => c.parts.filter((p) => typeof p.text === 'string').map((p) => p.text ?? ''));
      const text = lastUserText(texts);
      const wantsTools = Array.isArray(body.tools) && body.tools.length > 0;
      const wantsJson =
        (body.generationConfig as { responseMimeType?: string } | undefined)?.responseMimeType ===
        'application/json';
      const content = wantsJson
        ? JSON.stringify({ echo: text, provider })
        : `echo(${provider}): ${text}`;
      const usageMetadata = {
        promptTokenCount: USAGE.input,
        candidatesTokenCount: USAGE.output,
        totalTokenCount: USAGE.input + USAGE.output,
      };
      const meta = { modelVersion: model, responseId: 'resp_upstream' };
      const fnPart = {
        functionCall: { name: 'get_weather', args: { city: 'Paris' } },
        thoughtSignature: 'c2lnLW1vY2s=',
      };

      if (method === 'generateContent') {
        return {
          candidates: [
            {
              content: {
                role: 'model',
                parts: wantsTools ? [fnPart] : [{ text: 'hmm', thought: true }, { text: content }],
              },
              finishReason: 'STOP',
              index: 0,
            },
          ],
          usageMetadata,
          ...meta,
        };
      }
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      const cand = (parts: unknown[], finishReason?: string) => ({
        candidates: [
          {
            content: { role: 'model', parts },
            index: 0,
            ...(finishReason ? { finishReason } : {}),
          },
        ],
        ...meta,
      });
      if (wantsTools) {
        send(cand([fnPart]));
        send({ ...cand([{ text: '' }], 'STOP'), usageMetadata });
      } else {
        send(cand([{ text: content.slice(0, 6) }]));
        if (m === 'midstream-error') {
          send({
            error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' },
          });
          res.end();
          return reply;
        }
        send({ ...cand([{ text: content.slice(6) }], 'STOP'), usageMetadata });
      }
      res.end();
      return reply;
    },
  );

  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return {
    url: address,
    calls,
    mode,
    reset() {
      calls.length = 0;
      mode.clear();
    },
    close: () => app.close(),
  };
}
export type MockUpstream = Awaited<ReturnType<typeof startMockUpstream>>;
