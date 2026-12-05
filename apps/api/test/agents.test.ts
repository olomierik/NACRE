import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeMasterKey } from '../src/lib/crypto/master-key.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import { agentFetch } from '../src/modules/agents/transport.js';
import type { CatalogCache } from '../src/modules/inference/catalog.js';
import { MinerNetError } from '../src/modules/miners/net.js';
import { healthCheckEndpoint, loadEndpoint } from '../src/modules/miners/service.js';
import { bearer, buildTestApp, resetDb, signToken, TEST_MASTER_KEY_B64 } from './helpers.js';
import { startFakeAgent } from './fake-agent.js';
import { startFakeVllm } from './fake-vllm.js';
import { createApiKey, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';

const SERVED = 'pearl-ai/Test-8B-Instruct-pearl';
const PAYOUT = 'rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55';
const LOCAL_KEY = 'local-vllm-key-that-never-leaves-the-box';
const REDIS_PREFIX = `test:${randomUUID()}:`;

let app: FastifyInstance;
let app2: FastifyInstance;
let db: Db;
let redis: RedisClient;
let catalog: CatalogCache;
let catalog2: CatalogCache;
let upstream: MockUpstream;
let vllm: Awaited<ReturnType<typeof startFakeVllm>>;
let wsUrl: string;
let jwt: string;
const agents: { terminate(): void }[] = [];

beforeAll(async () => {
  upstream = await startMockUpstream();
  vllm = await startFakeVllm(SERVED);
  const envOverrides = {
    MINER_ALLOW_PRIVATE_URLS: 'true',
    RATE_LIMIT_RPM_PER_KEY: '100000',
    RATE_LIMIT_RPM_PER_ACCOUNT: '100000',
  } as const;
  // Two API instances sharing Postgres and Redis, as when the API is scaled out.
  ({ app, db, redis, catalog } = await buildTestApp({ envOverrides, redisPrefix: REDIS_PREFIX }));
  ({ app: app2, catalog: catalog2 } = await buildTestApp({
    envOverrides,
    redisPrefix: REDIS_PREFIX,
  }));
  wsUrl = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http', 'ws');
  // Listening, so the relay between the two instances runs as in production.
  await app2.listen({ host: '127.0.0.1', port: 0 });
});
beforeEach(async () => {
  for (const a of agents.splice(0)) a.terminate();
  await resetDb(db);
  await redis.flushdb();
  catalog.invalidate();
  catalog2.invalidate();
  vllm.reset();
  vllm.state.apiKey = LOCAL_KEY;
  await seedTestCatalog(db, upstream.url);
  await db.model.update({ where: { slug: 'test/echo' }, data: { minerModelName: SERVED } });
  jwt = await signToken({ sub: randomUUID(), aal: 'aal2' });
});
afterAll(async () => {
  for (const a of agents.splice(0)) a.terminate();
  await app.close();
  await app2.close();
  await upstream.close();
  await vllm.close();
});

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, target = app) =>
  target.inject({ method, url, headers: bearer(jwt), ...(payload ? { payload } : {}) });

async function addAgentEndpoint() {
  await call('POST', '/api/miner', { displayName: 'Ada GPUs', payoutAddress: PAYOUT });
  const res = await call('POST', '/api/miner/endpoints', {
    connection: 'agent',
    modelSlug: 'test/echo',
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ agentToken: string; command: string; endpoint: { id: string } }>();
}

async function connect(token: string, url = wsUrl, info = {}) {
  const agent = await startFakeAgent({
    connectUrl: `${url}/agent/v1/connect`,
    token,
    vllmUrl: vllm.url,
    vllmKey: LOCAL_KEY,
    info,
  });
  agents.push(agent);
  return agent;
}

async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function onboardedAgent() {
  const { agentToken, endpoint } = await addAgentEndpoint();
  const agent = await connect(agentToken);
  agent.hello();
  await agent.ready();
  await until(
    async () => (await loadEndpoint(db, endpoint.id))?.onboardedAt != null,
    'automatic onboarding',
  );
  // Miner endpoints get traffic only while listed on the marketplace (M18).
  const listed = await call('PUT', `/api/miner/endpoints/${endpoint.id}/listing`, {
    priceIn: '1',
    priceOut: '2',
  });
  expect(listed.statusCode).toBe(200);
  return { agent, endpointId: endpoint.id, agentToken };
}

describe('agent endpoints', () => {
  it('shows the token once, with a one-line install command', async () => {
    const { agentToken, command, endpoint } = await addAgentEndpoint();
    expect(agentToken).toMatch(/^nat_[A-Za-z0-9_-]{43}$/);
    expect(command).toBe(
      `curl -fsSL http://localhost:80/agent/install.sh | sudo NACRE_TOKEN='${agentToken}' bash`,
    );
    const row = await db.provider.findUniqueOrThrow({ where: { id: endpoint.id } });
    expect(row.baseUrl).toBe(`agent://${endpoint.id}/v1`);
    expect(row.agentTokenHash).not.toContain(agentToken);
    const listed = await call('GET', '/api/miner');
    expect(listed.body).not.toContain(agentToken);
    expect(listed.json<{ endpoints: unknown[] }>().endpoints).toEqual([
      expect.objectContaining({
        connection: 'agent',
        url: null,
        agent: expect.objectContaining({
          connected: false,
          tokenPrefix: agentToken.slice(0, 8),
        }) as unknown,
      }),
    ]);
    // Agent endpoints have no endpoint key to rotate.
    const rotate = await call('POST', `/api/miner/endpoints/${endpoint.id}/rotate-key`);
    expect(rotate.statusCode).toBe(400);
  });

  it('accepts only a valid token for an active endpoint', async () => {
    const bad = await connect('nat_wrong');
    expect(bad.opened).toEqual({ ok: false, status: 401 });
    const { agentToken, endpoint } = await addAgentEndpoint();
    await db.provider.update({ where: { id: endpoint.id }, data: { status: 'suspended' } });
    const suspended = await connect(agentToken);
    expect(suspended.opened).toEqual({ ok: false, status: 403 });
  });

  it('closes a socket that skips hello, sends junk or speaks another protocol version', async () => {
    const { agentToken } = await addAgentEndpoint();
    const early = await connect(agentToken);
    early.heartbeat();
    expect((await early.closed).code).toBe(4002);
    const junk = await connect(agentToken);
    junk.sendRaw('{"t":"nope"}');
    expect((await junk.closed).code).toBe(4400);
    const old = await connect(agentToken);
    old.hello(99);
    expect((await old.closed).code).toBe(4426);
  });

  it('onboards on its own once vLLM is up, and serves gateway traffic through the agent', async () => {
    const { agent, endpointId } = await onboardedAgent();
    const listed = await call('GET', '/api/miner');
    expect(listed.json<{ endpoints: { agent: unknown }[] }>().endpoints[0]?.agent).toMatchObject({
      connected: true,
      version: '0.1.0-test',
      gpus: [{ name: 'NVIDIA H100 80GB HBM3', memoryMiB: 81559, computeCap: '9.0' }],
      vllmHealthy: true,
      node: { synced: true },
    });
    const checks = await db.minerCheck.findFirstOrThrow({ where: { providerId: endpointId } });
    expect(checks.passed).toBe(true);

    const dev = await createApiKey(db, randomUUID(), { creditMicros: 1_000_000_000n });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0); // the share draw picks the miner
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: bearer(dev.secret),
        payload: {
          model: 'test/echo',
          stream: true,
          messages: [{ role: 'user', content: 'What is 17 + 25? Reply with only the number.' }],
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('"content":"42"');
      expect(res.body).toContain('data: [DONE]');
    } finally {
      random.mockRestore();
    }
    const event = await db.usageEvent.findFirstOrThrow();
    expect(event.providerId).toBe(endpointId);
    const earning = await db.ledgerEntry.findFirstOrThrow({ where: { type: 'miner_earning' } });
    expect(earning.amountMicros).toBe(event.costMicros);

    // vLLM only ever saw the agent's local key; Nacre's endpoint key never left the API.
    expect(new Set(vllm.state.requests.map((r) => r.auth))).toEqual(
      new Set([`Bearer ${LOCAL_KEY}`]),
    );
    expect(agent.received.every((f) => !('authorization' in f.headers))).toBe(true);
  });

  it('relays requests to an agent connected to another API instance', async () => {
    const { endpointId } = await onboardedAgent(); // connected to instance 1
    const ep = await loadEndpoint(db, endpointId);
    if (!ep) throw new Error('missing');
    // Instance 2 runs the health check and serves the traffic.
    const service = {
      db,
      masterKey: encodeMasterKey(TEST_MASTER_KEY_B64),
      allowPrivate: true,
      agents: app2.agents,
    };
    expect(await healthCheckEndpoint(service, ep)).toBe('active');
    const dev = await createApiKey(db, randomUUID(), { creditMicros: 1_000_000_000n });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const res = await app2.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: bearer(dev.secret),
        payload: {
          model: 'test/echo',
          messages: [{ role: 'user', content: 'capital of France?' }],
        },
      });
      expect(res.statusCode).toBe(200);
      expect(
        res.json<{ choices: { message: { content: string } }[] }>().choices[0]?.message.content,
      ).toBe('Paris');
    } finally {
      random.mockRestore();
    }
    expect((await db.usageEvent.findFirstOrThrow()).providerId).toBe(endpointId);
  });

  it('passes cancellations to the agent, and fails requests when it disconnects', async () => {
    const { agent, endpointId } = await onboardedAgent();
    for (const [hub, name] of [
      [app.agents, 'local'],
      [app2.agents, 'relayed'],
    ] as const) {
      const release = agent.holdResponses();
      const ac = new AbortController();
      const pending = hub.request(
        endpointId,
        { method: 'GET', path: '/v1/models', headers: {} },
        ac.signal,
      );
      const before = agent.received.length;
      await until(() => Promise.resolve(agent.received.length > before), `${name} request`);
      const id = agent.received.at(-1)?.id ?? '';
      ac.abort();
      await expect(pending).rejects.toThrow(MinerNetError);
      await until(() => Promise.resolve(agent.cancels.includes(id)), `${name} cancel`);
      release();
    }

    agent.holdResponses();
    const sent = agent.received.length;
    const pending = app2.agents.request(endpointId, {
      method: 'GET',
      path: '/health',
      headers: {},
    });
    await until(() => Promise.resolve(agent.received.length > sent), 'request');
    agent.terminate();
    await expect(pending).rejects.toThrow('The agent disconnected.');
    await until(async () => !(await app.agents.isConnected(endpointId)), 'disconnect');
    await until(
      async () =>
        (await db.provider.findUniqueOrThrow({ where: { id: endpointId } })).agentConnectedAt ===
        null,
      'connection cleared',
    );
    // A disconnected agent fails its health checks (and is paused after three in a row).
    const ep = await loadEndpoint(db, endpointId);
    if (!ep) throw new Error('missing');
    const service = {
      db,
      masterKey: encodeMasterKey(TEST_MASTER_KEY_B64),
      allowPrivate: true,
      agents: app.agents,
    };
    expect(await healthCheckEndpoint(service, ep)).toBe('active');
    expect(
      (await db.provider.findUniqueOrThrow({ where: { id: endpointId } })).healthFailures,
    ).toBe(1);
  });

  it('forwards only vLLM paths, and never Nacre credentials', async () => {
    const f = agentFetch(app.agents);
    const id = randomUUID();
    await expect(f(`agent://${id}/v1/completions`, { method: 'POST' })).rejects.toThrow(
      'This path is not available through the agent.',
    );
    await expect(f(`agent://${id}/metrics`)).rejects.toThrow(MinerNetError);
    await expect(f(`agent://${id}/v1/models`, { method: 'DELETE' })).rejects.toThrow(
      'Only GET and POST go through the agent.',
    );
    await expect(f(`agent://${id}/v1/models`)).rejects.toThrow('The agent is not connected.');

    const { agent, endpointId } = await onboardedAgent();
    const res = await f(`agent://${endpointId}/v1/models`, {
      headers: { authorization: 'Bearer nmk_secret', 'x-other': '1', accept: 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(agent.received.at(-1)?.headers).toEqual({ accept: 'application/json' });
  });

  it('replaces an older connection, and refuses a rotated token', async () => {
    const { agent, endpointId, agentToken } = await onboardedAgent();
    const second = await connect(agentToken);
    second.hello();
    await second.ready();
    expect((await agent.closed).code).toBe(4000);
    expect(await app.agents.isConnected(endpointId)).toBe(true);

    const rotated = await call('POST', `/api/miner/endpoints/${endpointId}/rotate-agent-token`);
    expect(rotated.statusCode).toBe(200);
    const { agentToken: fresh } = rotated.json<{ agentToken: string }>();
    expect(fresh).not.toBe(agentToken);
    expect((await connect(agentToken)).opened).toEqual({ ok: false, status: 401 });
    const third = await connect(fresh);
    expect(third.opened).toEqual({ ok: true });
  });

  it('gives the installer its configuration, and serves the installer', async () => {
    const { agentToken, endpoint } = await addAgentEndpoint();
    const res = await app.inject({
      method: 'GET',
      url: '/agent/v1/config',
      headers: { authorization: `Bearer ${agentToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      endpointId: endpoint.id,
      network: 'regtest',
      model: SERVED,
      rewardAddress: PAYOUT,
      connectUrl: 'ws://localhost:80/agent/v1/connect',
      images: {
        agent: 'ghcr.io/olomierik/nacre-agent:latest',
        miner: 'ghcr.io/pearl-research-labs/pearl/vllm-miner:latest',
        node: 'ghcr.io/pearl-research-labs/pearl/pearld:latest',
      },
      heartbeatSeconds: 15,
    });
    const anon = await app.inject({ method: 'GET', url: '/agent/v1/config' });
    expect(anon.statusCode).toBe(401);

    const script = await app.inject({ method: 'GET', url: '/agent/install.sh' });
    expect(script.statusCode).toBe(200);
    expect(script.headers['content-type']).toContain('text/x-shellscript');
    expect(script.body).toContain('NACRE_API_URL="${NACRE_API_URL:-http://localhost:80}"');
    expect(script.body).not.toContain('__NACRE_API_URL__');
  });
});
