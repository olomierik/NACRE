/**
 * Acceptance test for M3/M3b: the official `openai` Node SDK works against Nacre by
 * changing only `baseURL` and `apiKey` — for models served through every adapter
 * (OpenAI-compatible, Claude Messages, Gemini). Real HTTP end to end
 * (SDK → Nacre → adapter → mock upstream in that provider's wire format).
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import OpenAI from 'openai';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { buildTestApp, resetDb } from './helpers.js';
import { createApiKey, seedTestCatalog, type TestAdapter } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let upstream: MockUpstream;
let baseURL: string;
let client: OpenAI;

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, db, redis, catalog } = await buildTestApp());
  baseURL = `${await app.listen({ port: 0, host: '127.0.0.1' })}/v1`;
});
async function setUp(adapter: TestAdapter) {
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  upstream.reset();
  await seedTestCatalog(db, upstream.url, adapter);
  const { secret } = await createApiKey(db, randomUUID());
  // The only Nacre-specific configuration: base URL and key.
  client = new OpenAI({ baseURL, apiKey: secret, maxRetries: 0 });
}
afterAll(async () => {
  await app.close();
  await upstream.close();
});

describe.each<TestAdapter>(['openai_compat', 'anthropic', 'gemini'])(
  'official openai Node SDK via %s',
  (adapter) => {
    beforeEach(async () => {
      await setUp(adapter);
    });

    it('lists models', async () => {
      const ids: string[] = [];
      for await (const m of client.models.list()) ids.push(m.id);
      expect(ids).toContain('test/echo');
      expect(ids).toContain('auto-test');
    });

    it('creates a chat completion', async () => {
      const res = await client.chat.completions.create({
        model: 'test/echo',
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'hello' },
        ],
        temperature: 0,
      });
      expect(res.choices[0]?.message.content).toBe('echo(a): hello');
      expect(res.model).toBe('test/echo');
      expect(res.usage?.total_tokens).toBe(16);
    });

    it('exposes response headers (request id, provider)', async () => {
      const { response } = await client.chat.completions
        .create({ model: 'test/echo', messages: [{ role: 'user', content: 'hi' }] })
        .withResponse();
      expect(response.headers.get('x-request-id')).toMatch(/^req_/);
      expect(response.headers.get('x-nacre-provider')).toMatch(/^p_[0-9a-f]{12}$/);
    });

    it('streams', async () => {
      const stream = await client.chat.completions.create({
        model: 'test/echo',
        messages: [{ role: 'user', content: 'stream please' }],
        stream: true,
        stream_options: { include_usage: true },
      });
      let text = '';
      let usage: OpenAI.CompletionUsage | null | undefined;
      for await (const chunk of stream) {
        text += chunk.choices[0]?.delta.content ?? '';
        if (chunk.usage) usage = chunk.usage;
      }
      expect(text).toBe('echo(a): stream please');
      expect(usage?.completion_tokens).toBe(5);
    });

    it('streams with the SDK helper and falls back before the first token', async () => {
      upstream.mode.set('a', 'fail-500');
      const runner = client.chat.completions.stream({
        model: 'test/echo',
        messages: [{ role: 'user', content: 'x' }],
      });
      const final = await runner.finalChatCompletion();
      expect(final.choices[0]?.message.content).toBe('echo(b): x');
    });

    it('supports tool calling', async () => {
      const res = await client.chat.completions.create({
        model: 'test/echo',
        messages: [{ role: 'user', content: 'weather in Paris?' }],
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_weather',
              parameters: { type: 'object', properties: { city: { type: 'string' } } },
            },
          },
        ],
        tool_choice: 'auto',
      });
      const call = res.choices[0]?.message.tool_calls?.[0];
      expect(call?.type === 'function' && call.function.name).toBe('get_weather');
      expect(res.choices[0]?.finish_reason).toBe('tool_calls');
    });

    it('streams tool calls', async () => {
      const runner = client.chat.completions.stream({
        model: 'test/echo',
        messages: [{ role: 'user', content: 'weather?' }],
        tools: [
          { type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } },
        ],
      });
      const final = await runner.finalChatCompletion();
      const call = final.choices[0]?.message.tool_calls?.[0];
      expect(call?.type === 'function' && JSON.parse(call.function.arguments)).toEqual({
        city: 'Paris',
      });
    });

    it('supports JSON mode', async () => {
      const res = await client.chat.completions.create({
        model: 'test/echo',
        messages: [{ role: 'user', content: 'json please' }],
        response_format: { type: 'json_object' },
      });
      expect(JSON.parse(res.choices[0]?.message.content ?? '')).toMatchObject({
        echo: 'json please',
      });
    });

    it('raises typed SDK errors', async () => {
      await expect(
        client.chat.completions.create({
          model: 'test/nope',
          messages: [{ role: 'user', content: 'x' }],
        }),
      ).rejects.toBeInstanceOf(OpenAI.NotFoundError);

      const bad = new OpenAI({ baseURL, apiKey: 'nk_live_wrong', maxRetries: 0 });
      await expect(bad.models.list()).rejects.toBeInstanceOf(OpenAI.AuthenticationError);

      await expect(
        client.chat.completions.create({ model: 'test/echo', messages: [] }),
      ).rejects.toBeInstanceOf(OpenAI.BadRequestError);

      upstream.mode.set('a', 'fail-500');
      upstream.mode.set('b', 'fail-500');
      const err = await client.chat.completions
        .create({ model: 'test/echo', messages: [{ role: 'user', content: 'x' }] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OpenAI.InternalServerError);
      expect((err as InstanceType<typeof OpenAI.APIError>).status).toBe(502);
    });

    it('surfaces a mid-stream upstream failure as an SDK error', async () => {
      upstream.mode.set('a', 'midstream-error');
      const stream = await client.chat.completions.create({
        model: 'test/echo',
        messages: [{ role: 'user', content: 'x' }],
        stream: true,
      });
      const consume = async () => {
        for await (const _chunk of stream) {
          // drain
        }
      };
      await expect(consume()).rejects.toBeInstanceOf(OpenAI.APIError);
    });
  },
);
