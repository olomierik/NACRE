import { generateWebhookSecret } from '@aetherpay/core';
import { encryptSecret, enqueueEvent } from '@aetherpay/db';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ServiceDirectory } from '../src/services/directory.js';
import { registerPublicRoutes } from '../src/services/public.js';
import { runWebhookBatch } from '../src/services/webhooks.js';
import { createFixture, db, ENCRYPTION_KEY, logger, resetDb } from './helpers.js';

const rpcOk = (() =>
  Promise.resolve(
    new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x10' })),
  )) as unknown as typeof fetch;

function publicApp() {
  const app = new Hono();
  registerPublicRoutes(app, {
    prisma: db(),
    apiUrl: 'https://api.test',
    dashboardUrl: 'https://desk.test',
    rpcUrls: () => ['https://rpc.test'],
    fetchImpl: rpcOk,
  });
  return app;
}

beforeEach(resetDb);
afterAll(async () => {
  await db().$disconnect();
});

describe('public track records', () => {
  it('lists only public agents and serves their profile and ERC-8004 file', async () => {
    const f = await createFixture({ agentName: 'Momentum Bot' });
    await db().agent.create({ data: { projectId: f.projectId, name: 'secret-bot' } });
    await db().agent.update({
      where: { id: f.agentId },
      data: { publicSlug: 'momentum-bot', publicSince: new Date() },
    });
    const app = publicApp();

    const list = (await (await app.request('/v1/public/agents')).json()) as {
      agents: { slug: string; name: string }[];
    };
    expect(list.agents.map((a) => a.slug)).toEqual(['momentum-bot']);

    const profile = await app.request('/v1/public/agents/momentum-bot');
    expect(profile.status).toBe(200);
    expect(await profile.json()).toMatchObject({ name: 'Momentum Bot', slug: 'momentum-bot' });

    const reg = (await (
      await app.request('/v1/public/agents/momentum-bot/erc8004.json')
    ).json()) as {
      services: { name: string; endpoint: string }[];
      registrations: unknown[];
    };
    expect(reg.services).toEqual([
      { name: 'web', endpoint: 'https://desk.test/agents/momentum-bot' },
      { name: 'MCP', endpoint: 'https://api.test/mcp', version: '2025-06-18' },
    ]);
    expect(reg.registrations).toEqual([]);

    expect((await app.request('/v1/public/agents/secret-bot')).status).toBe(404);
    expect((await app.request('/v1/public/agents/NOT_A_SLUG')).status).toBe(404);
  });

  it('reports platform stats and status', async () => {
    await createFixture();
    const app = publicApp();
    const stats = (await (await app.request('/v1/public/stats')).json()) as {
      weeklyActiveAgents: number;
      totals: { agents: number };
    };
    expect(stats.weeklyActiveAgents).toBe(0);
    expect(stats.totals.agents).toBe(1);

    const status = (await (await app.request('/v1/public/status')).json()) as {
      ok: boolean;
      checks: { name: string; ok: boolean }[];
    };
    expect(status.checks.find((c) => c.name === 'Database')?.ok).toBe(true);
    expect(
      status.checks
        .filter((c) => c.name.includes('Base') || c.name.includes('Arbitrum'))
        .every((c) => c.ok),
    ).toBe(true);
  });
});

describe('alert channels', () => {
  it('delivers events to Telegram as a short message with a desk link', async () => {
    const f = await createFixture();
    await db().webhookEndpoint.create({
      data: {
        projectId: f.projectId,
        url: 'Telegram chat 42',
        events: ['approval.requested'],
        format: 'telegram',
        targetEncrypted: encryptSecret(
          JSON.stringify({ token: '1:abc', chatId: '42' }),
          ENCRYPTION_KEY,
        ),
        secretEncrypted: encryptSecret(generateWebhookSecret(), ENCRYPTION_KEY),
      },
    });
    await enqueueEvent(db(), f.projectId, 'approval.requested', {
      usd: '12.50',
      host: 'api.example.com',
      vaultName: 'Research',
    });
    const sent: { url: string; body: string }[] = [];
    const n = await runWebhookBatch({
      prisma: db(),
      encryptionKey: ENCRYPTION_KEY,
      logger,
      allowPrivateUrls: false,
      dashboardUrl: 'https://desk.test',
      post: (url, body) => {
        sent.push({ url, body });
        return Promise.resolve({ status: 200, body: 'ok' });
      },
    });
    expect(n).toBe(1);
    expect(sent[0]?.url).toBe('https://api.telegram.org/bot1:abc/sendMessage');
    const msg = JSON.parse(sent[0]?.body ?? '{}') as { chat_id: string; text: string };
    expect(msg.chat_id).toBe('42');
    expect(msg.text).toContain('Approval needed: $12.50 to api.example.com from vault "Research".');
    expect(msg.text).toContain(`https://desk.test/projects/${f.projectId}/approvals`);
    expect(await db().webhookDelivery.findFirstOrThrow()).toMatchObject({ status: 'SUCCEEDED' });
  });
});

describe('marketplace listings', () => {
  const manifest = {
    x402Version: 2,
    name: 'Weather',
    endpoints: [
      {
        path: '/v1/weather',
        method: 'GET',
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:8453',
            asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
            amount: '1000',
            payTo: '0x83729882916358BA0136999eD05F64F63E7CE0bb',
          },
        ],
      },
    ],
  };

  it('shows live listings and marks unreachable ones broken', async () => {
    const f = await createFixture();
    const good = await db().serviceListing.create({
      data: {
        projectId: f.projectId,
        manifestUrl: 'https://weather.test/.well-known/x402',
        name: 'Weather',
        endpoints: [],
      },
    });
    const bad = await db().serviceListing.create({
      data: {
        projectId: f.projectId,
        manifestUrl: 'https://down.test/.well-known/x402',
        name: 'Down',
        endpoints: [],
      },
    });
    const dir = new ServiceDirectory({
      prisma: db(),
      sources: [],
      ttlMs: 0,
      fetchImpl: ((url: string) =>
        url.startsWith('https://weather.test')
          ? Promise.resolve(new Response(JSON.stringify(manifest)))
          : Promise.reject(new Error('down'))) as unknown as typeof fetch,
    });
    const list = await dir.list();
    expect(list.map((s) => [s.name, s.source])).toEqual([['Weather', 'listed']]);
    expect(list[0]?.endpoints[0]?.url).toBe('https://weather.test/v1/weather');
    expect(await db().serviceListing.findUniqueOrThrow({ where: { id: good.id } })).toMatchObject({
      status: 'LIVE',
      lastError: null,
    });
    expect(await db().serviceListing.findUniqueOrThrow({ where: { id: bad.id } })).toMatchObject({
      status: 'BROKEN',
      lastError: 'down',
    });
  });
});
