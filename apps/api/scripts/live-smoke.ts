/**
 * Manual live smoke test against a running Nacre API with real upstream keys.
 * Not run in CI. Spends a few tokens.
 *
 *   NACRE_BASE_URL=http://localhost:4000/v1 NACRE_API_KEY=nk_live_… \
 *     pnpm --filter @nacre/api live-smoke [model]
 *
 * Prerequisites: the provider has a platform key (`pnpm providers set-key <slug>`) and
 * resale enabled (`pnpm providers resale <slug> on`), or BYOK (M3c).
 */
import OpenAI from 'openai';

const baseURL = process.env.NACRE_BASE_URL ?? 'http://localhost:4000/v1';
const apiKey = process.env.NACRE_API_KEY;
if (!apiKey) throw new Error('Set NACRE_API_KEY');
const model = process.argv[2] ?? 'auto-cheap';
const out = (s: string) => process.stdout.write(`${s}\n`);

const client = new OpenAI({ baseURL, apiKey });

const models: string[] = [];
for await (const m of client.models.list()) models.push(m.id);
out(`models (${models.length}): ${models.join(', ')}`);

const { data, response } = await client.chat.completions
  .create({
    model,
    messages: [{ role: 'user', content: 'Reply with exactly: pong' }],
    max_completion_tokens: 16,
  })
  .withResponse();
out(
  `chat [${data.model} via ${response.headers.get('x-nacre-provider') ?? '?'}]: ${data.choices[0]?.message.content ?? ''}`,
);
out(`usage: ${JSON.stringify(data.usage)}`);

let text = '';
const stream = await client.chat.completions.create({
  model,
  messages: [{ role: 'user', content: 'Count from 1 to 5.' }],
  stream: true,
  stream_options: { include_usage: true },
  max_completion_tokens: 64,
});
for await (const chunk of stream) text += chunk.choices[0]?.delta.content ?? '';
out(`stream: ${text.replace(/\s+/g, ' ').trim()}`);
