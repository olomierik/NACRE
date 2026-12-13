import { describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import {
  AnthropicProvider,
  compilePolicy,
  describePolicy,
  heuristicCompile,
  HeuristicProvider,
  localProvider,
  openAIProvider,
  PolicyCompileError,
  ProviderError,
  providerFromEnv,
  xaiProvider,
  type JsonRequest,
  type LLMProvider,
  type WirePolicy,
} from '../src/index.js';

const ADDR = '0x1111111111111111111111111111111111111111';

function wire(partial: Partial<WirePolicy> = {}): WirePolicy {
  const lists = () => ({ domains: null, networks: null, assets: null, payTo: null });
  return {
    limits: {
      perRequest: null,
      hourly: null,
      daily: null,
      weekly: null,
      monthly: null,
      total: null,
    },
    rateLimit: null,
    allow: lists(),
    deny: lists(),
    schedule: null,
    testnetOnly: null,
    requireBond: null,
    explanation: [],
    unsupported: [],
    ...partial,
  };
}

class FakeProvider implements LLMProvider {
  readonly name = 'fake';
  readonly model = 'fake-1';
  readonly calls: JsonRequest[] = [];
  constructor(private readonly answers: Array<unknown>) {}
  generateJson(req: JsonRequest): Promise<unknown> {
    this.calls.push(req);
    const a = this.answers.shift();
    if (a instanceof Error) return Promise.reject(a);
    return Promise.resolve(a);
  }
}

describe('compilePolicy', () => {
  it('normalizes model output into a valid policy', async () => {
    const provider = new FakeProvider([
      wire({
        limits: {
          perRequest: '$0.05',
          hourly: null,
          daily: '10',
          weekly: null,
          monthly: null,
          total: null,
        },
        allow: {
          domains: ['https://api.weather.com/v1/forecast'],
          networks: ['base', 'Arbitrum One'],
          assets: ['usdc'],
          payTo: null,
        },
        explanation: ['5 cents per call', '$10 a day'],
      }),
    ]);
    const r = await compilePolicy(
      'Max 5 cents per call and $10 a day, only api.weather.com, on Base or Arbitrum, USDC only',
      { provider },
    );
    expect(r.policy.limits).toEqual({ perRequest: '0.05', daily: '10' });
    expect(r.policy.allow).toEqual({
      domains: ['api.weather.com'],
      networks: ['eip155:8453', 'eip155:42161'],
      assets: ['USDC'],
    });
    expect(r.explanation).toHaveLength(2);
    expect(r.attempts).toBe(1);
    expect(r.provider).toBe('fake');
    // The user's text is wrapped as data, and the JSON schema is passed along.
    expect(provider.calls[0]?.prompt).toContain('<policy>');
    expect(provider.calls[0]?.schema).toHaveProperty('properties');
  });

  it('retries with validator errors, then succeeds', async () => {
    const bad = wire({
      limits: {
        perRequest: 'five dollars',
        hourly: null,
        daily: null,
        weekly: null,
        monthly: null,
        total: null,
      },
    });
    const good = wire({
      limits: {
        perRequest: '5',
        hourly: null,
        daily: null,
        weekly: null,
        monthly: null,
        total: null,
      },
    });
    const provider = new FakeProvider([bad, good]);
    const r = await compilePolicy('no more than five dollars per request', { provider });
    expect(r.policy.limits.perRequest).toBe('5');
    expect(r.attempts).toBe(2);
    expect(provider.calls[1]?.prompt).toContain('rejected by the validator');
    expect(provider.calls[1]?.prompt).toContain('limits.perRequest');
  });

  it('gives up after maxAttempts with the issues', async () => {
    const provider = new FakeProvider([{ nope: true }, { nope: true }]);
    const err = await compilePolicy('whatever', { provider }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PolicyCompileError);
    expect((err as PolicyCompileError).issues.length).toBeGreaterThan(0);
  });

  it('retries retryable provider errors but not others', async () => {
    const ok = wire({ testnetOnly: true });
    const p1 = new FakeProvider([new ProviderError('fake', 'overloaded', true), ok]);
    await expect(compilePolicy('testnet only', { provider: p1 })).resolves.toMatchObject({
      attempts: 2,
    });
    const p2 = new FakeProvider([new ProviderError('fake', 'refused', false)]);
    await expect(compilePolicy('testnet only', { provider: p2 })).rejects.toThrow('refused');
  });

  it('drops addresses and domains that are not in the user text', async () => {
    const provider = new FakeProvider([
      wire({
        limits: {
          perRequest: '1',
          hourly: null,
          daily: null,
          weekly: null,
          monthly: null,
          total: null,
        },
        allow: {
          domains: ['api.good.com', 'evil.example'],
          networks: null,
          assets: null,
          payTo: [ADDR, '0x2222222222222222222222222222222222222222'],
        },
      }),
    ]);
    const r = await compilePolicy(
      `Only pay ${ADDR.toUpperCase().replace('0X', '0x')} at api.good.com, $1 max`,
      {
        provider,
      },
    );
    expect(r.policy.allow.payTo).toEqual([ADDR]);
    expect(r.policy.allow.domains).toEqual(['api.good.com']);
    expect(r.warnings.join('\n')).toContain('0x2222');
    expect(r.warnings.join('\n')).toContain('evil.example');
  });

  it('builds schedules and warns about missing limits and UTC hours', async () => {
    const provider = new FakeProvider([
      wire({ schedule: { timezone: 'UTC', days: [5, 1, 1], startHour: 9, endHour: null } }),
    ]);
    const r = await compilePolicy('mondays and fridays after 9', { provider });
    expect(r.policy.schedule).toEqual({
      timezone: 'UTC',
      days: [1, 5],
      hours: { start: 9, end: 24 },
    });
    expect(r.warnings.some((w) => w.includes('no spending limit'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('UTC'))).toBe(true);
  });

  it('rejects empty and oversized input without calling the provider', async () => {
    const provider = new FakeProvider([]);
    await expect(compilePolicy('   ', { provider })).rejects.toThrow('empty');
    await expect(compilePolicy('x'.repeat(5000), { provider })).rejects.toThrow('longer');
    expect(provider.calls).toHaveLength(0);
  });
});

describe('heuristic compiler', () => {
  it('understands common phrases end to end', async () => {
    const r = await compilePolicy(
      'Spend at most $0.10 per request and $25 per day. Never pay evil.com. Only on Base. 30 requests per minute. Weekdays between 9am and 5pm Europe/Berlin.',
      { provider: new HeuristicProvider() },
    );
    expect(r.policy.limits).toEqual({ perRequest: '0.1', daily: '25' });
    expect(r.policy.deny.domains).toEqual(['evil.com']);
    expect(r.policy.allow.networks).toEqual(['eip155:8453']);
    expect(r.policy.rateLimit).toEqual({ maxRequests: 30, windowSeconds: 60 });
    expect(r.policy.schedule).toEqual({
      timezone: 'Europe/Berlin',
      days: [1, 2, 3, 4, 5],
      hours: { start: 9, end: 17 },
    });
    expect(r.unsupported).toEqual([]);
  });

  it('handles testnet-only, totals and unsupported clauses', () => {
    const w = heuristicCompile(
      'Testnet only. $100 in total. Ask me before buying anything expensive.',
    );
    expect(w.testnetOnly).toBe(true);
    expect(w.limits.total).toBe('100');
    expect(w.unsupported).toEqual(['Ask me before buying anything expensive.']);
  });

  it('reads "only pay bonded APIs"', () => {
    expect(heuristicCompile('Only pay bonded APIs.').requireBond).toEqual({
      minBondUsd: null,
      minUptimePct: null,
    });
    expect(heuristicCompile('Pay any API.').requireBond).toBe(null);
    expect(heuristicCompile("Don't require bonded APIs.").requireBond).toBe(null);
  });

  it('reads the bond size and uptime without taking them as spending limits', () => {
    const w = heuristicCompile(
      'Only use bonded APIs with a bond of at least $5,000 and 99.5% uptime. Max $5 a day.',
    );
    expect(w.requireBond).toEqual({ minBondUsd: '5000', minUptimePct: 99.5 });
    expect(w.limits).toMatchObject({ daily: '5', perRequest: null, total: null });
  });

  it('compiles and describes the bonded rule', async () => {
    const r = await compilePolicy('Only pay bonded APIs with a $5,000 bond and 99.5% uptime.', {
      provider: new HeuristicProvider(),
    });
    expect(r.policy.requireBond).toEqual({ minBondUsd: '5000', minUptimePct: 99.5 });
    expect(describePolicy(r.policy)).toContain(
      'Only pay bonded APIs with a bond of at least $5000 and at least 99.5% uptime over 30 days (refunded from the bond if they break their promise).',
    );
  });

  it('keeps limits that follow a bonded clause', () => {
    const w = heuristicCompile('Only bonded APIs and max $5 a day.');
    expect(w.requireBond).toEqual({ minBondUsd: null, minUptimePct: null });
    expect(w.limits).toMatchObject({ daily: '5', perRequest: null, total: null });
  });

  it('maps testnet chain names', () => {
    const w = heuristicCompile('Only pay on Base Sepolia.');
    expect(w.allow.networks).toEqual(['eip155:84532']);
  });
});

describe('describePolicy', () => {
  it('summarizes the enforced rules', async () => {
    const r = await compilePolicy(
      'Max $2 per request, $50 a week, only api.a.com, never on Polygon.',
      {
        provider: new HeuristicProvider(),
      },
    );
    expect(describePolicy(r.policy)).toEqual([
      'At most $2 per payment.',
      'At most $50 in any 7-day window.',
      'Only pay api.a.com.',
      'Never pay on Polygon.',
    ]);
  });
});

describe('OpenAI-compatible providers', () => {
  function mockFetch(body: unknown, status = 200) {
    return vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
  }
  const req: JsonRequest = {
    system: 'sys',
    prompt: 'p',
    schemaName: 'aetherpay_policy',
    schema: { type: 'object' },
  };

  it('sends a strict json_schema request to OpenAI', async () => {
    const f = mockFetch({ choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }] });
    const p = openAIProvider({ apiKey: 'sk-test', model: 'my-model', fetch: f });
    await expect(p.generateJson(req)).resolves.toEqual({ a: 1 });
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body.model).toBe('my-model');
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'aetherpay_policy', schema: { type: 'object' }, strict: true },
    });
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
  });

  it('targets xAI and local servers, stripping code fences', async () => {
    const f = mockFetch({ choices: [{ message: { content: '```json\n{"b":2}\n```' } }] });
    await expect(
      xaiProvider({ apiKey: 'x', model: 'grok-x', fetch: f }).generateJson(req),
    ).resolves.toEqual({ b: 2 });
    expect(f.mock.calls[0]?.[0]).toBe('https://api.x.ai/v1/chat/completions');
    const g = mockFetch({ choices: [{ message: { content: '{"c":3}' } }] });
    await localProvider({ model: 'llama', jsonMode: 'json_object', fetch: g }).generateJson(req);
    expect(g.mock.calls[0]?.[0]).toBe('http://localhost:11434/v1/chat/completions');
    const body = JSON.parse(g.mock.calls[0]?.[1]?.body as string) as {
      messages: Array<{ content: string }>;
    };
    expect(body.messages[0]?.content).toContain('JSON Schema');
  });

  it('maps HTTP errors and refusals', async () => {
    const p429 = openAIProvider({
      apiKey: 'k',
      model: 'm',
      fetch: mockFetch({ error: { message: 'slow down' } }, 429),
    });
    await expect(p429.generateJson(req)).rejects.toMatchObject({ retryable: true });
    const p400 = openAIProvider({
      apiKey: 'k',
      model: 'm',
      fetch: mockFetch({ error: { message: 'bad' } }, 400),
    });
    await expect(p400.generateJson(req)).rejects.toMatchObject({ retryable: false });
    const refusal = openAIProvider({
      apiKey: 'k',
      model: 'm',
      fetch: mockFetch({ choices: [{ message: { content: null, refusal: 'no' } }] }),
    });
    await expect(refusal.generateJson(req)).rejects.toThrow('declined');
  });

  it('requires https for remote servers', () => {
    expect(() => localProvider({ model: 'm', baseUrl: 'http://10.0.0.5:8000/v1' })).toThrow(
      'https',
    );
  });
});

describe('AnthropicProvider', () => {
  function stubClient(response: Partial<Anthropic.Beta.BetaMessage>) {
    const create = vi.fn(() => Promise.resolve(response));
    const client = { beta: { messages: { create } } } as unknown as Anthropic;
    return { client, create };
  }
  const req: JsonRequest = {
    system: 'sys',
    prompt: 'p',
    schemaName: 'x',
    schema: { type: 'object' },
  };

  it('uses structured outputs and the server-side refusal fallback', async () => {
    const { client, create } = stubClient({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '{"ok":true}', citations: null }],
    });
    const p = new AnthropicProvider({ client });
    await expect(p.generateJson(req)).resolves.toEqual({ ok: true });
    expect(p.model).toBe('claude-opus-5-5');
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(params.fallbacks).toBe('default');
    expect(params.output_config).toEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: { type: 'object' } },
    });
    expect(params).not.toHaveProperty('thinking');
    expect(params.system).toBe('sys');
  });

  it('can turn the fallback off', async () => {
    const { client, create } = stubClient({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '{}', citations: null }],
    });
    await new AnthropicProvider({ client, fallback: false }).generateJson(req);
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(params).not.toHaveProperty('fallbacks');
    expect(params).not.toHaveProperty('betas');
  });

  it('reports refusals and truncation', async () => {
    const r = stubClient({ stop_reason: 'refusal', content: [] });
    await expect(new AnthropicProvider({ client: r.client }).generateJson(req)).rejects.toThrow(
      'declined',
    );
    const t = stubClient({
      stop_reason: 'max_tokens',
      content: [{ type: 'text', text: '{"a', citations: null }],
    });
    await expect(
      new AnthropicProvider({ client: t.client }).generateJson(req),
    ).rejects.toMatchObject({
      retryable: true,
    });
  });
});

describe('providerFromEnv', () => {
  it('picks providers from env and validates requirements', () => {
    expect(providerFromEnv({}).name).toBe('heuristic');
    expect(providerFromEnv({ ANTHROPIC_API_KEY: 'k' }).name).toBe('anthropic');
    expect(
      providerFromEnv({ POLICY_LLM_PROVIDER: 'grok', XAI_API_KEY: 'k', POLICY_LLM_MODEL: 'm' })
        .name,
    ).toBe('xai');
    expect(() => providerFromEnv({ POLICY_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k' })).toThrow(
      'POLICY_LLM_MODEL',
    );
    expect(() => providerFromEnv({ POLICY_LLM_PROVIDER: 'nope' })).toThrow('Unknown');
    expect(
      providerFromEnv({ POLICY_LLM_PROVIDER: 'local', POLICY_LLM_MODEL: 'llama3' }).model,
    ).toBe('llama3');
  });
});
