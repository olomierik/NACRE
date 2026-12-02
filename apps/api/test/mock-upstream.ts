import Fastify from 'fastify';

export type Mode =
  'ok' | 'fail-500' | 'bad-400' | 'auth-401' | 'hang' | 'midstream-error' | 'empty-stream';

export interface UpstreamCall {
  provider: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

interface Msg {
  role: string;
  content?: unknown;
}

/**
 * A local OpenAI-compatible upstream for tests: /<provider>/v1/chat/completions.
 * Behaviour per provider is switchable at runtime via `mode`.
 */
export async function startMockUpstream() {
  const app = Fastify({ forceCloseConnections: true });
  const calls: UpstreamCall[] = [];
  const mode = new Map<string, Mode>();

  app.get('/:provider/v1/models', () => ({ object: 'list', data: [{ id: 'upstream-model' }] }));

  app.post<{ Params: { provider: string } }>(
    '/:provider/v1/chat/completions',
    async (req, reply) => {
      const provider = req.params.provider;
      const body = req.body as Record<string, unknown>;
      calls.push({ provider, authorization: req.headers.authorization, body });
      const m = mode.get(provider) ?? 'ok';

      if (m === 'fail-500')
        return reply.code(500).send({ error: { message: 'upstream exploded' } });
      if (m === 'auth-401') {
        return reply.code(401).send({
          error: {
            message: 'Incorrect API key provided: sk-plat-SECRET-123456',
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
          usage,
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
