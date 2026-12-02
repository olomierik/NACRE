import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { anonProvider } from '../src/modules/usage/provider-label.js';
import { bearer, buildTestApp, errorOf, resetDb, signToken } from './helpers.js';
import { createApiKey, PLATFORM_KEYS, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let logs: string[];
let upstream: MockUpstream;
let key: string;
let seeded: Awaited<ReturnType<typeof seedTestCatalog>>;

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog, logs } = await buildTestApp({
    captureLogs: true,
    envOverrides: { LOG_LEVEL: 'info' },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  logs.length = 0;
  seeded = await seedTestCatalog(db, upstream.url);
  key = (await createApiKey(db, randomUUID())).secret;
});
afterAll(async () => {
  await app.close();
  await upstream.close();
});

const chat = (payload: Record<string, unknown>, k = key) =>
  app.inject({ method: 'POST', url: '/v1/chat/completions', headers: bearer(k), payload });
const hello = { model: 'test/echo', messages: [{ role: 'user', content: 'hello' }] };

function sseEvents(body: string): unknown[] {
  return body
    .split('\n\n')
    .filter((e) => e.startsWith('data: '))
    .map((e) => e.slice(6))
    .map((d) => (d === '[DONE]' ? d : (JSON.parse(d) as unknown)));
}

describe('API key authentication', () => {
  it('rejects missing, malformed, unknown and revoked keys', async () => {
    const none = await app.inject({ method: 'POST', url: '/v1/chat/completions', payload: hello });
    expect(none.statusCode).toBe(401);
    expect(errorOf(none).code).toBe('missing_api_key');

    expect(errorOf(await chat(hello, 'sk-not-ours')).code).toBe('invalid_api_key');
    expect((await chat(hello, `nk_live_${'x'.repeat(43)}`)).statusCode).toBe(401);

    // Revoking via the dashboard API works immediately despite the auth cache.
    const userId = randomUUID();
    const k = await createApiKey(db, userId);
    expect((await chat(hello, k.secret)).statusCode).toBe(200);
    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/keys/${k.id}`,
      headers: bearer(await signToken({ sub: userId })),
    });
    expect(revoke.statusCode).toBe(200);
    expect((await chat(hello, k.secret)).statusCode).toBe(401);
  });

  it('rejects keys of suspended accounts', async () => {
    const userId = randomUUID();
    const k = await createApiKey(db, userId);
    await db.account.update({ where: { id: userId }, data: { status: 'suspended' } });
    const res = await chat(hello, k.secret);
    expect(res.statusCode).toBe(403);
    expect(errorOf(res).code).toBe('account_suspended');
  });
});

describe('GET /v1/models', () => {
  it('lists reachable models and aliases only', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/models', headers: bearer(key) });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      object: string;
      data: { id: string; object: string; owned_by: string }[];
    }>();
    expect(body.object).toBe('list');
    expect(body.data.map((m) => m.id).sort()).toEqual(['auto-test', 'test/echo', 'test/text-only']);
    expect(body.data[0]).toMatchObject({ object: 'model' });
  });
});

describe('POST /v1/chat/completions — non-streaming', () => {
  it('routes to the cheapest provider, rewriting model and id', async () => {
    const res = await chat({ ...hello, seed: 1, metadata: { dropped: true } });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      id: string;
      model: string;
      choices: { message: { content: string } }[];
      usage: unknown;
    }>();
    expect(body.model).toBe('test/echo');
    expect(body.id).toBe(`chatcmpl-${String(res.headers['x-request-id'])}`);
    expect(body.choices[0]?.message.content).toBe('echo(a): hello');
    expect(body.usage).toMatchObject({ prompt_tokens: 11, completion_tokens: 5 });
    expect(res.headers['x-nacre-provider']).toBe(anonProvider(seeded.providers.a.id));
    expect(res.headers['x-ratelimit-remaining-requests']).toBeDefined();

    const call = upstream.calls[0];
    expect(call?.authorization).toBe(`Bearer ${PLATFORM_KEYS.a}`);
    expect(call?.body.model).toMatch(/^up-/);
    expect(call?.body).not.toHaveProperty('metadata');
    expect(call?.body.seed).toBe(1);
  });

  it('falls back to the next provider when one fails before responding', async () => {
    upstream.mode.set('a', 'fail-500');
    const res = await chat({ ...hello, seed: 1 });
    expect(res.statusCode).toBe(200);
    expect(
      res.json<{ choices: { message: { content: string } }[] }>().choices[0]?.message.content,
    ).toBe('echo(b): hello');
    expect(upstream.calls.map((c) => c.provider)).toEqual(['a', 'b']);
    // Provider b doesn't accept `seed`: it was stripped.
    expect(upstream.calls[1]?.body).not.toHaveProperty('seed');
  });

  it('falls back on upstream auth failure', async () => {
    upstream.mode.set('a', 'auth-401');
    expect((await chat(hello)).statusCode).toBe(200);
    expect(upstream.calls.map((c) => c.provider)).toEqual(['a', 'b']);
  });

  it('does not retry client errors from upstream', async () => {
    upstream.mode.set('a', 'bad-400');
    const res = await chat(hello);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toMatchObject({ type: 'invalid_request_error', param: 'temperature' });
    expect(upstream.calls).toHaveLength(1);
  });

  it('returns 502 when every provider fails, and never leaks key fragments', async () => {
    upstream.mode.set('a', 'auth-401');
    upstream.mode.set('b', 'fail-500');
    const res = await chat(hello);
    expect(res.statusCode).toBe(502);
    expect(errorOf(res).type).toBe('upstream_error');
    expect(res.body).not.toContain('SECRET');
  });

  it('opens the circuit after repeated failures and stops calling the bad provider', async () => {
    upstream.mode.set('a', 'fail-500');
    for (let i = 0; i < 5; i++) expect((await chat(hello)).statusCode).toBe(200);
    upstream.reset();
    upstream.mode.set('a', 'fail-500');
    expect((await chat(hello)).statusCode).toBe(200);
    expect(upstream.calls.map((c) => c.provider)).toEqual(['b']);
  });

  it('serves tool calls and JSON mode', async () => {
    const tools = await chat({
      ...hello,
      tools: [
        { type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } },
      ],
    });
    expect(tools.json<{ choices: { finish_reason: string }[] }>().choices[0]?.finish_reason).toBe(
      'tool_calls',
    );
    const json = await chat({ ...hello, response_format: { type: 'json_object' } });
    const content =
      json.json<{ choices: { message: { content: string } }[] }>().choices[0]?.message.content ??
      '';
    expect(JSON.parse(content)).toMatchObject({ echo: 'hello' });
  });

  it.each([
    ['unknown model', { model: 'test/nope', messages: hello.messages }, 404, 'model_not_found'],
    [
      'inactive model',
      { model: 'test/inactive', messages: hello.messages },
      404,
      'model_not_found',
    ],
    [
      'vision on a text-only model',
      {
        model: 'test/text-only',
        messages: [
          { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/y.png' } }] },
        ],
      },
      400,
      'unsupported_capability',
    ],
    ['too many output tokens', { ...hello, max_tokens: 100_000 }, 400, 'max_tokens_exceeded'],
    [
      'a model only reachable with BYOK',
      { model: 'test/byok-only', messages: hello.messages },
      403,
      'byok_required',
    ],
  ])('rejects %s', async (_label, payload, status, code) => {
    const res = await chat(payload);
    expect(res.statusCode).toBe(status);
    expect(errorOf(res).code).toBe(code);
    expect(upstream.calls).toHaveLength(0);
  });

  it('validates the request body', async () => {
    const res = await chat({ model: 'test/echo', messages: [] });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toMatchObject({ type: 'invalid_request_error', param: 'messages' });
  });

  it('routes aliases across models by capability', async () => {
    const res = await chat({
      model: 'auto-test',
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/y.png' } }] },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ model: string }>().model).toBe('test/echo');
  });

  it('logs usage metadata but never prompts, completions or keys', async () => {
    await chat({ ...hello, messages: [{ role: 'user', content: 'TOP-SECRET-PROMPT' }] });
    const all = logs.join('\n');
    expect(all).toContain('"msg":"inference usage"');
    expect(all).toMatch(/"inputTokens":11/);
    expect(all).toMatch(/"priceMicros":"21"/); // 11 in × $1/1M + 5 out × $2/1M, rounded up per side
    expect(all).not.toContain('TOP-SECRET-PROMPT');
    expect(all).not.toContain('echo(a)');
    expect(all).not.toContain(PLATFORM_KEYS.a);
    expect(all).not.toContain(key);
  });
});

describe('POST /v1/chat/completions — streaming', () => {
  it('streams OpenAI chunks, rewrites id/model, ends with [DONE]', async () => {
    const res = await chat({ ...hello, stream: true });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['x-nacre-provider']).toBe(anonProvider(seeded.providers.a.id));
    const events = sseEvents(res.body);
    expect(events.at(-1)).toBe('[DONE]');
    const chunks = events.slice(0, -1) as {
      id: string;
      model: string;
      choices: { delta: { content?: string } }[];
      usage?: unknown;
    }[];
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('echo(a): hello');
    expect(new Set(chunks.map((c) => c.id))).toEqual(
      new Set([`chatcmpl-${String(res.headers['x-request-id'])}`]),
    );
    expect(chunks.every((c) => c.model === 'test/echo' && c.usage === undefined)).toBe(true);
    // Usage was still requested upstream for metering.
    expect(upstream.calls[0]?.body.stream_options).toEqual({ include_usage: true });
  });

  it('includes the usage chunk only when the client asks for it', async () => {
    const res = await chat({ ...hello, stream: true, stream_options: { include_usage: true } });
    const events = sseEvents(res.body) as {
      choices?: unknown[];
      usage?: { total_tokens: number };
    }[];
    const usageChunk = events.find((e) => typeof e === 'object' && e.choices?.length === 0);
    expect(usageChunk?.usage?.total_tokens).toBe(16);
  });

  it('falls back before the first token', async () => {
    upstream.mode.set('a', 'fail-500');
    const res = await chat({ ...hello, stream: true });
    expect(res.statusCode).toBe(200);
    const text = (
      sseEvents(res.body).slice(0, -1) as { choices: { delta: { content?: string } }[] }[]
    )
      .map((c) => c.choices[0]?.delta.content ?? '')
      .join('');
    expect(text).toBe('echo(b): hello');
  });

  it('falls back when the first token takes too long', async () => {
    upstream.mode.set('a', 'hang');
    const res = await chat({ ...hello, stream: true });
    expect(res.statusCode).toBe(200);
    expect(upstream.calls.map((c) => c.provider)).toEqual(['a', 'b']);
  });

  it('falls back when a stream ends without any chunk', async () => {
    upstream.mode.set('a', 'empty-stream');
    const res = await chat({ ...hello, stream: true });
    expect(res.statusCode).toBe(200);
    expect(upstream.calls.map((c) => c.provider)).toEqual(['a', 'b']);
  });

  it('reports a mid-stream failure in-band and does not retry', async () => {
    upstream.mode.set('a', 'midstream-error');
    const res = await chat({ ...hello, stream: true });
    expect(res.statusCode).toBe(200);
    const events = sseEvents(res.body) as { error?: { type: string } }[];
    expect(events.at(-1)).toMatchObject({ error: { type: 'upstream_error' } });
    expect(events).not.toContain('[DONE]');
    expect(upstream.calls).toHaveLength(1);
  });

  it('returns a normal JSON error when nothing could start streaming', async () => {
    upstream.mode.set('a', 'fail-500');
    upstream.mode.set('b', 'fail-500');
    const res = await chat({ ...hello, stream: true });
    expect(res.statusCode).toBe(502);
    expect(res.headers['content-type']).toContain('application/json');
  });
});

describe('rate limits', () => {
  it('returns 429 with retry-after once the per-key bucket is empty', async () => {
    const limited = await buildTestApp({ envOverrides: { RATE_LIMIT_RPM_PER_KEY: '2' } });
    try {
      const send = () =>
        limited.app.inject({ method: 'GET', url: '/v1/models', headers: bearer(key) });
      expect((await send()).statusCode).toBe(200);
      const second = await send();
      expect(second.headers['x-ratelimit-remaining-requests']).toBe('0');
      const third = await send();
      expect(third.statusCode).toBe(429);
      expect(errorOf(third)).toMatchObject({
        type: 'rate_limit_error',
        code: 'rate_limit_exceeded',
      });
      expect(Number(third.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      await limited.app.close();
    }
  });
});
