import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for a Pearl vLLM miner (vLLM's OpenAI-compatible server): GET /health,
 * GET /v1/models, POST /v1/chat/completions, Bearer auth like `--api-key`. Behaviour is
 * switchable so tests can play honest, lazy and dishonest miners.
 */
export interface FakeVllmState {
  apiKey: string | null;
  models: string[];
  /** Model name reported in completions (a swapped model reports another). */
  answersAs: string | null;
  mode: 'correct' | 'wrong' | 'down' | 'redirect';
  requests: { path: string; auth: string | undefined }[];
}

const ANSWERS: [RegExp, string][] = [
  [/17 \+ 25/, '42'],
  [/capital of France/, 'Paris'],
  [/9 or 12/, '12'],
  [/word OK/, 'OK'],
  [/days are in a week/, '7'],
];

export async function startFakeVllm(model: string) {
  const state: FakeVllmState = {
    apiKey: null,
    models: [model],
    answersAs: null,
    mode: 'correct',
    requests: [],
  };
  const server: Server = createServer((req, res) => {
    const path = req.url ?? '/';
    state.requests.push({ path, auth: req.headers.authorization });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (state.mode === 'down') {
      res.destroy();
      return;
    }
    if (state.mode === 'redirect') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
      res.end();
      return;
    }
    if (path === '/health') {
      res.writeHead(200);
      res.end();
      return;
    }
    if (state.apiKey && req.headers.authorization !== `Bearer ${state.apiKey}`) {
      send(401, { error: 'Unauthorized' });
      return;
    }
    if (path === '/v1/models') {
      send(200, { object: 'list', data: state.models.map((id) => ({ id, object: 'model' })) });
      return;
    }
    if (path === '/v1/chat/completions' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c: Buffer) => {
        raw += c.toString();
      });
      req.on('end', () => {
        const body = JSON.parse(raw) as { messages: { content: string }[]; stream?: boolean };
        const prompt = body.messages.at(-1)?.content ?? '';
        const right = ANSWERS.find(([re]) => re.test(prompt))?.[1] ?? 'I do not know';
        const content = state.mode === 'wrong' ? 'banana' : right;
        // Token counts vary with the prompt so money rounding is exercised.
        const usage = {
          prompt_tokens: 7 + prompt.length,
          completion_tokens: 3 + (prompt.length % 11),
          total_tokens: 10 + prompt.length + (prompt.length % 11),
        };
        const model = state.answersAs ?? state.models[0];
        if (body.stream === true) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const chunk = (delta: object, extra: object = {}) =>
            `data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`;
          res.write(chunk({ role: 'assistant', content }));
          res.write(
            `data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', model, choices: [], usage })}\n\n`,
          );
          res.end('data: [DONE]\n\n');
          return;
        }
        send(200, {
          id: 'chatcmpl-fake',
          object: 'chat.completion',
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content },
              finish_reason: 'stop',
            },
          ],
          usage,
        });
      });
      return;
    }
    send(404, { error: 'not found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    state,
    reset() {
      state.apiKey = null;
      state.models = [model];
      state.answersAs = null;
      state.mode = 'correct';
      state.requests.length = 0;
    },
    close: () =>
      new Promise<void>((r) => {
        server.close(() => {
          r();
        });
      }),
  };
}
