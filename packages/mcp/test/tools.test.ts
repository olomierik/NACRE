import { describe, expect, it } from 'vitest';
import { AetherPayClient, buildPublicTools, buildTools } from '../src/index.js';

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
  it('reads the agent budget with its key', async () => {
    const f = fake([{ status: 200, body: { agent: { id: 'a1' } } }]);
    const r = await f.tool('budget').run({});
    expect(r.isError).toBeUndefined();
    expect(f.calls[0]).toMatchObject({
      url: 'https://api.test/v1/agent/me',
      method: 'GET',
      auth: 'Bearer ak_test_x',
    });
  });

  it('retries server errors on reads', async () => {
    const f = fake([
      { status: 503, body: {} },
      { status: 200, body: { vaults: [] } },
    ]);
    const r = await f.tool('vaults_list').run({});
    expect(r.isError).toBeUndefined();
    expect(f.calls).toHaveLength(2);
  });

  it('reports API errors without retrying 4xx', async () => {
    const f = fake([
      { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Vault not found' } } },
    ]);
    const r = await f.tool('vault_status').run({ vaultId: 'nope' });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toBe('Privex Labs API error 404 NOT_FOUND: Vault not found');
    expect(f.calls).toHaveLength(1);
  });

  it('pays through the agent SDK only when a wallet is configured', async () => {
    const noWallet = buildTools(new AetherPayClient({ baseUrl: 'https://api.test/', apiKey: 'k' }));
    expect(noWallet.some((t) => t.name === 'pay')).toBe(false);
    const seen: string[] = [];
    const tools = buildTools(new AetherPayClient({ baseUrl: 'https://api.test/', apiKey: 'k' }), {
      pay: (url) => {
        seen.push(url);
        return Promise.resolve({
          response: new Response('{"answer":42}', { status: 200 }),
          payment: {
            amount: '10000',
            amountUsd: '0.01',
            network: 'eip155:8453',
            payTo: '0xseller',
            transaction: '0xtx',
            explorerUrl: 'https://basescan.org/tx/0xtx',
          },
        });
      },
    });
    const pay = tools.find((t) => t.name === 'pay');
    if (!pay) throw new Error('no pay tool');
    const r = await pay.run({ url: 'https://data.test/q', method: 'GET' });
    expect(r.content[0]?.text).toMatch(/^Paid \$0\.01 on eip155:8453 to 0xseller/);
    expect(seen).toEqual(['https://data.test/q']);
    const insecure = await pay.run({ url: 'http://data.test/q', method: 'GET' });
    expect(insecure.isError).toBe(true);
  });
});

const guarantee = {
  id: 'g1',
  name: 'Weather API',
  endpointUrl: 'https://svc.test/v1/x',
  method: 'GET',
  status: 'ACTIVE',
  bonded: true,
  bondUsd: '10000',
  minBondUsd: '5000',
  provider: { name: 'Svc' },
  terms: {
    uptimePct: '99.9',
    p95LatencyMs: 800,
    maxErrorRatePct: '1',
    maxSchemaFailPct: '1',
    payoutMultiple: 10,
    epochCapUsd: '5000',
    epochSeconds: 3600,
  },
  score30d: {
    uptimePct: '99.95',
    p95LatencyMs: 420,
    errorRatePct: '0.2',
    epochs: 720,
    breachedEpochs: 2,
    paidOutUsd: '3000',
  },
  reliabilityUrl: 'https://privex.world/guarantees/g1',
};

describe('public tools', () => {
  function publicTools(route: (url: string, init?: RequestInit) => unknown) {
    const seen: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
    const fetchImpl = ((url: string, init?: RequestInit) => {
      seen.push({
        url,
        method: init?.method ?? 'GET',
        auth: new Headers(init?.headers).get('authorization'),
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      return Promise.resolve(new Response(JSON.stringify(route(url, init)), { status: 200 }));
    }) as typeof fetch;
    const client = new AetherPayClient({ baseUrl: 'https://api.test', apiKey: '', fetchImpl });
    const tools = new Map(buildPublicTools(client).map((t) => [t.name, t]));
    const tool = (n: string) => {
      const t = tools.get(n);
      if (!t) throw new Error(`no tool ${n}`);
      return t;
    };
    return { seen, tool, names: [...tools.keys()] };
  }

  it('work without an API key and send no Authorization header', async () => {
    const p = publicTools(() => ({
      services: [
        {
          name: 'Svc',
          live: true,
          guarantee: { bonded: true, bondUsd: '10000', uptimePct: '99.9' },
          endpoints: [
            {
              url: 'https://svc.test/v1/x',
              method: 'POST',
              prices: [{ usd: '0.001', networkName: 'Base' }],
            },
          ],
        },
      ],
    }));
    expect(p.names).toEqual([
      'x402_services',
      'guarantee_lookup',
      'reliability_score',
      'claim_status',
      'claim_payout',
    ]);
    const svc = await p.tool('x402_services').run({});
    expect(svc.content[0]?.text).toContain('[bonded $10000, 99.9% uptime promised]');
    expect(svc.content[0]?.text).toContain('POST https://svc.test/v1/x from $0.001 on Base');
    expect(p.seen.every((s) => s.auth === null)).toBe(true);
  });

  it('looks up the bond behind a URL before paying', async () => {
    const p = publicTools((url) =>
      url.includes('nobody') ? { guarantees: [] } : { guarantees: [guarantee] },
    );
    const r = await p.tool('guarantee_lookup').run({ url: 'https://svc.test/v1/x?q=1' });
    expect(p.seen[0]?.url).toBe(
      'https://api.test/v1/guarantees?url=https%3A%2F%2Fsvc.test%2Fv1%2Fx%3Fq%3D1',
    );
    expect(r.content[0]?.text).toMatch(
      /^Weather API \(GET https:\/\/svc.test\/v1\/x\): bonded \$10000/,
    );
    expect(r.content[0]?.text).toContain('pays 10x spend in broken periods, up to $5000 per epoch');
    const none = await p.tool('guarantee_lookup').run({ url: 'https://nobody.test/' });
    expect(none.content[0]?.text).toMatch(/^No bonded guarantee covers this URL/);
    const bad = await p.tool('guarantee_lookup').run({});
    expect(bad.isError).toBe(true);
  });

  it('summarizes reliability and payouts, and asks for claims', async () => {
    const p = publicTools((url) => {
      if (url.includes('/reliability')) return { summary: guarantee.score30d, epochs: [] };
      if (url.endsWith('/claim')) return { claims: [{}, {}], totalUsd: '30', relayed: true };
      return { buyer: '0x1', claimableUsd: '30', pendingUsd: '5', payouts: [] };
    });
    const rel = await p.tool('reliability_score').run({ id: 'g1', range: '7d' });
    expect(p.seen[0]?.url).toBe('https://api.test/v1/guarantees/g1/reliability?range=7d');
    expect(rel.content[0]?.text).toMatch(/^7d: 99.95% up, p95 420 ms, errors 0.2%, 2 of 720/);
    const buyer = `0x${'1'.repeat(40)}`;
    const st = await p.tool('claim_status').run({ buyer });
    expect(st.content[0]?.text).toMatch(/^\$30 claimable now, \$5 waiting/);
    const cl = await p.tool('claim_payout').run({ buyer, relay: true });
    expect(p.seen[2]).toMatchObject({
      url: `https://api.test/v1/payouts/${buyer}/claim`,
      method: 'POST',
      body: { relay: true },
    });
    expect(cl.content[0]?.text).toMatch(new RegExp(`^The relayer will claim \\$30 to ${buyer}\\.`));
  });
});
