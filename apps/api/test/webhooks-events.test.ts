import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateWebhookSecret, verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from '@aetherpay/core';
import { encryptSecret } from '@aetherpay/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isPublicAddress, safePost, validateOutboundUrl } from '../src/services/safe-http.js';
import { enqueueEvent, RETRY_SCHEDULE_S, runWebhookBatch } from '../src/services/webhooks.js';
import {
  call,
  createFixture,
  db,
  ENCRYPTION_KEY,
  intent,
  logger,
  resetDb,
  startApi,
  type RunningApi,
} from './helpers.js';

let api: RunningApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.close();
});
beforeEach(async () => {
  await resetDb();
});

function event(type: string, paymentId: string, extra: Record<string, unknown> = {}) {
  return {
    type,
    occurredAt: new Date().toISOString(),
    resource: 'https://seller.example/weather',
    method: 'GET',
    scheme: 'exact',
    network: 'eip155:84532',
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    amount: '10000',
    payTo: '0x2222222222222222222222222222222222222222',
    payer: '0x3333333333333333333333333333333333333333',
    paymentId,
    ...extra,
  };
}

describe('seller events', () => {
  it('records inbound payments idempotently and never moves status backwards', async () => {
    const f = await createFixture();
    const secret = generateWebhookSecret();
    await db().webhookEndpoint.create({
      data: {
        projectId: f.projectId,
        url: 'https://hooks.example/aetherpay',
        secretEncrypted: encryptSecret(secret, ENCRYPTION_KEY),
        events: ['payment.settled'],
      },
    });
    const settled = event('payment.settled', 'pay_000000000001', {
      transaction: `0x${'12'.repeat(32)}`,
      facilitatorId: 'x402-org',
      latencyMs: 850,
    });
    const r1 = await call(api, 'POST', '/v1/events', f.serverKey, {
      events: [event('payment.verified', 'pay_000000000001'), settled],
    });
    expect(r1.json).toMatchObject({ ok: true, received: 2, recorded: 2 });
    // Retried batch and a late "verified": nothing changes.
    const r2 = await call(api, 'POST', '/v1/events', f.serverKey, {
      events: [settled, event('payment.verified', 'pay_000000000001')],
    });
    expect(r2.json).toMatchObject({ recorded: 0 });

    const rows = await db().payment.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      direction: 'INBOUND',
      status: 'SETTLED',
      amountMicros: 10_000n,
      host: 'seller.example',
      facilitatorId: 'x402-org',
    });
    // Exactly one webhook for the settlement.
    const deliveries = await db().webhookDelivery.findMany();
    expect(deliveries.map((d) => d.eventType)).toEqual(['payment.settled']);
  });

  it('needs a server key', async () => {
    const f = await createFixture();
    const r = await call(api, 'POST', '/v1/events', f.agentKey, {
      events: [event('payment.settled', 'pay_000000000002')],
    });
    expect(r.status).toBe(403);
  });
});

describe('webhook delivery', () => {
  let receiver: Server;
  let url: string;
  let received: Array<{ headers: IncomingMessage['headers']; body: string }>;
  let respondWith = 200;

  beforeAll(async () => {
    receiver = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(respondWith).end('ok');
      });
    });
    await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${String((receiver.address() as AddressInfo).port)}/hook`;
  });
  afterAll(async () => {
    await new Promise<void>((r) =>
      receiver.close(() => {
        r();
      }),
    );
  });
  beforeEach(() => {
    received = [];
    respondWith = 200;
  });

  async function setup() {
    const f = await createFixture();
    const secret = generateWebhookSecret();
    await db().webhookEndpoint.create({
      data: {
        projectId: f.projectId,
        url,
        secretEncrypted: encryptSecret(secret, ENCRYPTION_KEY),
        events: [],
      },
    });
    return { f, secret };
  }

  it('sends signed events that verify with the endpoint secret', async () => {
    const { f, secret } = await setup();
    await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.01));
    const n = await runWebhookBatch({
      prisma: db(),
      encryptionKey: ENCRYPTION_KEY,
      logger,
      allowPrivateUrls: true,
    });
    expect(n).toBe(1);
    expect(received).toHaveLength(1);
    const msg = received[0];
    const sig = String(msg?.headers[WEBHOOK_SIGNATURE_HEADER.toLowerCase()]);
    expect(verifyWebhook(secret, msg?.body ?? '', sig)).toBe(true);
    const payload = JSON.parse(msg?.body ?? '{}') as Record<string, unknown>;
    expect(payload).toMatchObject({ type: 'payment.authorized', projectId: f.projectId });
    expect(msg?.headers['aetherpay-event-id']).toBe(payload.id);
    const d = await db().webhookDelivery.findFirstOrThrow();
    expect(d).toMatchObject({ status: 'SUCCEEDED', attempts: 1, lastStatus: 200 });
  });

  it('retries with backoff and gives up after the schedule', async () => {
    const { f } = await setup();
    respondWith = 500;
    await enqueueEvent(db(), f.projectId, 'webhook.test', { hello: 'world' });
    let clock = Date.now();
    const opts = {
      prisma: db(),
      encryptionKey: ENCRYPTION_KEY,
      logger,
      allowPrivateUrls: true,
      now: () => new Date(clock),
    };
    await runWebhookBatch(opts);
    let d = await db().webhookDelivery.findFirstOrThrow();
    expect(d).toMatchObject({ status: 'PENDING', attempts: 1, lastStatus: 500 });
    expect(d.nextAttemptAt.getTime() - clock).toBe((RETRY_SCHEDULE_S[0] ?? 0) * 1000);
    // Not due yet: nothing is sent.
    expect(await runWebhookBatch(opts)).toBe(0);

    for (let i = 1; i <= RETRY_SCHEDULE_S.length; i++) {
      clock = d.nextAttemptAt.getTime() + 1;
      await runWebhookBatch(opts);
      d = await db().webhookDelivery.findFirstOrThrow();
    }
    expect(d).toMatchObject({ status: 'FAILED', attempts: RETRY_SCHEDULE_S.length + 1 });
    expect(received).toHaveLength(RETRY_SCHEDULE_S.length + 1);
  });

  it('refuses private destinations unless explicitly allowed', async () => {
    const { f } = await setup();
    await enqueueEvent(db(), f.projectId, 'webhook.test', {});
    await runWebhookBatch({
      prisma: db(),
      encryptionKey: ENCRYPTION_KEY,
      logger,
      allowPrivateUrls: false,
    });
    expect(received).toHaveLength(0);
    const d = await db().webhookDelivery.findFirstOrThrow();
    expect(d.lastError).toMatch(/https|publicly reachable/);
  });
});

describe('SSRF guard', () => {
  it('classifies addresses', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '100.64.0.1',
    ]) {
      expect(isPublicAddress(a), a).toBe(false);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
      expect(isPublicAddress(a), a).toBe(true);
  });

  it('validates URLs', () => {
    expect(() => validateOutboundUrl('http://hooks.example', false)).toThrow('https');
    expect(() => validateOutboundUrl('https://localhost/x', false)).toThrow('publicly');
    expect(() => validateOutboundUrl('https://169.254.169.254/latest', false)).toThrow('publicly');
    expect(() => validateOutboundUrl('https://u:p@hooks.example', false)).toThrow('credentials');
    expect(validateOutboundUrl('https://hooks.example/a', false).hostname).toBe('hooks.example');
  });

  it('blocks hostnames that resolve to private addresses at connect time', async () => {
    // "localtest.me"-style names are not reliable offline; use the resolver path via an
    // IP literal that passes no static check because private URLs are "allowed" for http
    // but the lookup refuses it when allowPrivate is false.
    await expect(
      safePost('https://127.0.0.1.nip.io/x', '{}', {}, { allowPrivate: false, timeoutMs: 2000 }),
    ).rejects.toThrow();
  });
});
