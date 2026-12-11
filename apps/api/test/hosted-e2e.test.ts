/**
 * Full loop through the real API and Postgres:
 * seller (Express + @aetherpay/server in hosted mode, AetherPay is its facilitator) and
 * buyer (@aetherpay/agent with server-side authorization), with a real secp256k1 key.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAgent, PolicyDeniedError } from '@aetherpay/agent';
import { createAetherPay } from '@aetherpay/server';
import { aetherpayExpress } from '@aetherpay/server/express';
import express from 'express';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixture, db, resetDb, startApi, type Fixture, type RunningApi } from './helpers.js';
import { MockFacilitator, NETWORK, PAY_TO } from './mock-facilitator.js';

let api: RunningApi;
let seller: Server;
let sellerUrl: string;
let facilitator: MockFacilitator;
let buyer: Fixture;
let sellerProject: Fixture;

beforeAll(async () => {
  await resetDb();
  facilitator = new MockFacilitator();
  api = await startApi([{ id: 'mock', client: facilitator }]);
  sellerProject = await createFixture({ agentName: 'unused' });
  buyer = await createFixture({ agentPolicy: { limits: { perRequest: '0.05', daily: '0.02' } } });

  const aether = createAetherPay({
    payTo: PAY_TO,
    networks: [NETWORK],
    hosted: true,
    apiKey: sellerProject.serverKey,
    apiUrl: api.url,
  });
  const app = express();
  app.use(aetherpayExpress(aether, { 'GET /weather': { price: '$0.01', description: 'Weather' } }));
  app.get('/weather', (_req, res) => res.json({ temp: 21 }));
  seller = createServer(app);
  await new Promise<void>((r) => seller.listen(0, '127.0.0.1', r));
  sellerUrl = `http://127.0.0.1:${String((seller.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise<void>((r) =>
    seller.close(() => {
      r();
    }),
  );
  await api.close();
});

describe('hosted facilitator + agent authorization', () => {
  it('pays end to end and records both sides', async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const agent = createAgent({ evm: account, apiKey: buyer.agentKey, apiUrl: api.url });
    const { response, payment } = await agent.pay(`${sellerUrl}/weather`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ temp: 21 });
    expect(payment?.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    expect(facilitator.settled).toHaveLength(1);

    // Agent reports asynchronously after the response; give it a moment.
    await expect
      .poll(
        async () =>
          (await db().payment.findFirst({ where: { projectId: buyer.projectId } }))?.status,
      )
      .toBe('SETTLED');
    const outbound = await db().payment.findFirstOrThrow({ where: { projectId: buyer.projectId } });
    expect(outbound).toMatchObject({
      direction: 'OUTBOUND',
      agentId: buyer.agentId,
      amountMicros: 10_000n,
      transaction: payment?.transaction,
    });

    const inbound = await db().payment.findFirstOrThrow({
      where: { projectId: sellerProject.projectId },
    });
    expect(inbound).toMatchObject({
      direction: 'INBOUND',
      status: 'SETTLED',
      facilitatorId: 'mock',
      payer: account.address,
      transaction: payment?.transaction,
    });

    await api.registry.flush();
    const obs = await db().facilitatorObservation.findMany({ where: { facilitatorId: 'mock' } });
    expect(obs.map((o) => o.operation).sort()).toEqual(
      expect.arrayContaining(['settle', 'verify']),
    );
  });

  it('stops the agent before it signs once the daily budget is used', async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const agent = createAgent({ evm: account, apiKey: buyer.agentKey, apiUrl: api.url });
    await agent.pay(`${sellerUrl}/weather`); // $0.01 + $0.01 = the $0.02 daily limit
    const err = await agent.pay(`${sellerUrl}/weather`).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PolicyDeniedError);
    expect((err as PolicyDeniedError).code).toBe('DAILY_LIMIT');
    expect(facilitator.settled).toHaveLength(2);
  });
});
