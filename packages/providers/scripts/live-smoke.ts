/**
 * Manual live smoke test for the native adapters, using real provider keys from env.
 * Not run in CI; spends a few tokens. Model names are arguments (never hard-coded).
 *
 *   ANTHROPIC_API_KEY=… pnpm --filter @nacre/providers live-smoke anthropic <model>
 *   GEMINI_API_KEY=…    pnpm --filter @nacre/providers live-smoke gemini <model>
 *   OPENAI_COMPAT_API_KEY=… OPENAI_COMPAT_BASE_URL=https://…/v1 \
 *     pnpm --filter @nacre/providers live-smoke openai_compat <model>
 *
 * Checks: plain completion, streaming (with usage), tool call, JSON mode.
 */
import type { ChatCompletionRequest } from '@nacre/shared';
import { getAdapter, UpstreamError, type AdapterKind, type UpstreamCtx } from '../src/index.js';

const [kindArg, model] = process.argv.slice(2);
const out = (s: string) => process.stdout.write(`${s}\n`);

const CONFIG: Record<AdapterKind, { keyEnv: string; baseUrl: string | undefined }> = {
  anthropic: {
    keyEnv: 'ANTHROPIC_API_KEY',
    baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
  },
  gemini: {
    keyEnv: 'GEMINI_API_KEY',
    baseUrl: process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
  },
  openai_compat: { keyEnv: 'OPENAI_COMPAT_API_KEY', baseUrl: process.env.OPENAI_COMPAT_BASE_URL },
};

if (!kindArg || !(kindArg in CONFIG) || !model) {
  out('Usage: live-smoke <anthropic|gemini|openai_compat> <upstream-model-name>');
  process.exit(2);
}
const kind = kindArg as AdapterKind;
const adapter = getAdapter(kind);
const cfg = CONFIG[kind];
const apiKey = process.env[cfg.keyEnv];
if (!adapter || !apiKey || !cfg.baseUrl) {
  out(`Set ${cfg.keyEnv}${kind === 'openai_compat' ? ' and OPENAI_COMPAT_BASE_URL' : ''}.`);
  process.exit(2);
}

const ctx: UpstreamCtx = {
  baseUrl: cfg.baseUrl,
  apiKey,
  upstreamModelName: model,
  maxOutputTokens: 1024,
  firstTokenTimeoutMs: 30_000,
};
const ask = (content: string): ChatCompletionRequest => ({
  model,
  messages: [{ role: 'user', content }],
  max_tokens: 256,
});

async function step(name: string, run: () => Promise<string>): Promise<boolean> {
  try {
    out(`✓ ${name}: ${await run()}`);
    return true;
  } catch (e) {
    out(
      `✗ ${name}: ${e instanceof UpstreamError ? `${e.error.status} ${e.error.code ?? ''} ${e.error.message}` : String(e)}`,
    );
    return false;
  }
}

const results = [
  await step('chat', async () => {
    const r = await adapter.chat(ask('Reply with exactly: pong'), ctx);
    return `${JSON.stringify(r.choices[0]?.message.content)} usage=${JSON.stringify(r.usage)}`;
  }),
  await step('stream', async () => {
    let text = '';
    let usage = '';
    for await (const c of await adapter.chatStream(ask('Count from 1 to 5.'), ctx)) {
      text += c.choices[0]?.delta.content ?? '';
      if (c.usage) usage = JSON.stringify(c.usage);
    }
    return `${JSON.stringify(text.trim())} usage=${usage}`;
  }),
  await step('tool call', async () => {
    const r = await adapter.chat(
      {
        ...ask('What is the weather in Paris? Use the tool.'),
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_weather',
              parameters: {
                type: 'object',
                properties: { city: { type: 'string' } },
                required: ['city'],
              },
            },
          },
        ],
        tool_choice: 'auto',
      },
      ctx,
    );
    const call = r.choices[0]?.message.tool_calls?.[0];
    if (!call)
      throw new Error(`no tool call (finish_reason=${String(r.choices[0]?.finish_reason)})`);
    return `${call.function.name}(${call.function.arguments})`;
  }),
  await step('json mode', async () => {
    const r = await adapter.chat(
      {
        ...ask('Return a JSON object with a key "ok" set to true.'),
        response_format: { type: 'json_object' },
      },
      ctx,
    );
    const content = r.choices[0]?.message.content ?? '';
    JSON.parse(content);
    return content;
  }),
];
process.exitCode = results.every(Boolean) ? 0 : 1;
