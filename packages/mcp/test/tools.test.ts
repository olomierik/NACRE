import { describe, expect, it } from 'vitest';
import { AetherPayClient, buildTools } from '../src/index.js';

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
  auth: string | null;
}

function fake(responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = ((url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined,
      auth: new Headers(init?.headers).get('authorization'),
    });
    const r = responses.shift() ?? { status: 500, body: {} };
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status }));
  }) as typeof fetch;
  const client = new AetherPayClient({
    baseUrl: 'https://api.test/',
    apiKey: 'ak_test_x',
    fetchImpl,
    retries: 2,
  });
  const tools = new Map(buildTools(client).map((t) => [t.name, t]));
  return {
    calls,
    tool: (n: string) => {
      const t = tools.get(n);
      if (!t) throw new Error(`no tool ${n}`);
      return t;
    },
  };
}

describe('mcp tools', () => {
  it('places an order with an idempotency key and summarizes the fill', async () => {
    const f = fake([
      {
        status: 200,
        body: { status: 'filled', fill: { usd: '25', shares: '0.25', priceUsd: '100' } },
      },
    ]);
    const r = await f
      .tool('order_place')
      .run({ vaultId: 'v1', side: 'buy', symbol: 'nvda', amountUsd: '25' });
    expect(r.isError).toBeUndefined();
    expect(r.content[0]?.text).toMatch(/^Filled: 0.25 at \$100 for \$25/);
    expect(f.calls[0]).toMatchObject({
      url: 'https://api.test/v1/agent/vaults/v1/orders',
      method: 'POST',
      auth: 'Bearer ak_test_x',
      body: { side: 'buy', symbol: 'NVDA', amountUsd: '25' },
    });
    expect(f.calls[0]?.body?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('retries server errors with the same idempotency key', async () => {
    const f = fake([
      { status: 503, body: {} },
      { status: 200, body: { status: 'refused', code: 'ORDER_SIZE', reason: 'too big' } },
    ]);
    const r = await f
      .tool('order_place')
      .run({ vaultId: 'v1', side: 'buy', symbol: 'BTC', amountUsd: '999' });
    expect(r.content[0]?.text).toMatch(/^Refused \(ORDER_SIZE\): too big/);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1]?.body?.idempotencyKey).toBe(f.calls[0]?.body?.idempotencyKey);
  });

  it('reports API errors without retrying 4xx', async () => {
    const f = fake([
      { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Vault not found' } } },
    ]);
    const r = await f.tool('vault_status').run({ vaultId: 'nope' });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toBe('AetherPay API error 404 NOT_FOUND: Vault not found');
    expect(f.calls).toHaveLength(1);
  });

  it('previews without an idempotency key', async () => {
    const f = fake([{ status: 200, body: { status: 'preview', wouldFill: true } }]);
    const r = await f
      .tool('order_preview')
      .run({ vaultId: 'v1', side: 'sell', symbol: 'ETH', all: true });
    expect(r.content[0]?.text).toMatch(/^Preview: this order would fill/);
    expect(f.calls[0]?.url).toBe('https://api.test/v1/agent/vaults/v1/orders/preview');
    expect(f.calls[0]?.body).toEqual({ side: 'sell', symbol: 'ETH', all: true });
  });

  it('hands a LIVE swap to the agent and confirms it without an idempotency key', async () => {
    const f = fake([
      {
        status: 200,
        body: {
          status: 'awaiting_signature',
          mode: 'live',
          orderId: 'o1',
          live: { wallet: '0xabc', transactions: [{}, {}], expiresAt: '2026-12-12T00:05:00Z' },
        },
      },
      {
        status: 200,
        body: {
          status: 'filled',
          mode: 'live',
          fill: { usd: '25', shares: '0.01', priceUsd: '2500' },
        },
      },
    ]);
    const placed = await f
      .tool('order_place')
      .run({ vaultId: 'v1', side: 'buy', symbol: 'ETH', amountUsd: '25' });
    expect(placed.content[0]?.text).toMatch(/^LIVE swap ready: sign and send the 2 transaction/);
    const hash = `0x${'a'.repeat(64)}`;
    const done = await f.tool('order_confirm').run({ vaultId: 'v1', orderId: 'o1', txHash: hash });
    expect(done.content[0]?.text).toMatch(/Real swap, verified on chain/);
    expect(f.calls[1]).toMatchObject({
      url: 'https://api.test/v1/agent/vaults/v1/orders/o1/confirm',
      method: 'POST',
      body: { txHash: hash },
    });
    expect(f.calls[1]?.body?.idempotencyKey).toBeUndefined();
  });
});
