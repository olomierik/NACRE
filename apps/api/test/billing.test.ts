import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { holds as makeHolds } from '../src/billing/holds.js';
import { ledgerBalance } from '../src/billing/ledger.js';
import {
  paymentProviderError,
  type CheckoutSessionInfo,
  type Payments,
  type SubscriptionInfo,
} from '../src/billing/payments.js';
import type { Db } from '../src/lib/db.js';
import type { RedisClient } from '../src/lib/redis.js';
import { bearer, buildTestApp, errorOf, resetDb, signToken } from './helpers.js';

const WHSEC = 'whsec_test_secret_for_signatures';
const PRICE_PRO = 'price_test_pro';

// Real Stripe SDK, used only for webhook signing/verification (no network).
const stripe = new Stripe('sk_test_signatures_only');

/** Fake Stripe API: records sessions; signatures are verified for real. */
function fakePayments() {
  const sessions = new Map<string, CheckoutSessionInfo>();
  const subscriptions = new Map<string, SubscriptionInfo>();
  const customers: string[] = [];
  const state = { failNext: false };
  let n = 0;
  const payments: Payments = {
    createCustomer({ accountId }) {
      const id = `cus_${accountId.slice(0, 8)}_${String(++n)}`;
      customers.push(id);
      return Promise.resolve(id);
    },
    createTopUpCheckout({ customerId, accountId, amountCents }) {
      if (state.failNext) {
        state.failNext = false;
        // What createStripePayments throws when the Stripe API is unreachable.
        return Promise.reject(
          paymentProviderError(new Error('getaddrinfo ENOTFOUND api.stripe.com')),
        );
      }
      const id = `cs_test_${String(++n)}`;
      sessions.set(id, {
        id,
        mode: 'payment',
        paymentStatus: 'unpaid',
        amountTotal: amountCents,
        currency: 'usd',
        clientReferenceId: accountId,
        customerId,
        paymentIntentId: `pi_${id}`,
        metadata: { accountId, kind: 'topup' },
      });
      return Promise.resolve({ id, url: `https://checkout.stripe.test/${id}` });
    },
    createSubscriptionCheckout({ accountId, plan }) {
      const id = `cs_sub_${String(++n)}`;
      sessions.set(id, {
        id,
        mode: 'subscription',
        paymentStatus: 'paid',
        amountTotal: 0,
        currency: 'usd',
        clientReferenceId: accountId,
        customerId: null,
        paymentIntentId: null,
        metadata: { accountId, kind: 'subscription', plan },
      });
      return Promise.resolve({ id, url: `https://checkout.stripe.test/${id}` });
    },
    createPortal() {
      return Promise.resolve({ url: 'https://billing.stripe.test/portal' });
    },
    retrieveCheckoutSession(id) {
      const s = sessions.get(id);
      return s ? Promise.resolve(s) : Promise.reject(new Error(`no session ${id}`));
    },
    retrieveSubscription(id) {
      const s = subscriptions.get(id);
      return s ? Promise.resolve(s) : Promise.reject(new Error(`no subscription ${id}`));
    },
    constructEvent(raw, signature) {
      return stripe.webhooks.constructEvent(raw, signature, WHSEC);
    },
  };
  return { payments, sessions, subscriptions, customers, state };
}

let app: FastifyInstance;
let db: Db;
let redis: RedisClient;
let fake: ReturnType<typeof fakePayments>;
let accountId: string;
let jwt: string;

beforeAll(async () => {
  fake = fakePayments();
  ({ app, db, redis } = await buildTestApp({
    payments: fake.payments,
    envOverrides: { STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_PRICE_PRO: PRICE_PRO },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  await redis.flushdb();
  fake.sessions.clear();
  fake.subscriptions.clear();
  jwt = await signToken({ sub: randomUUID() });
  // Provision the user + account.
  const me = await app.inject({ method: 'GET', url: '/api/me', headers: bearer(jwt) });
  accountId = me.json<{ account: { id: string } }>().account.id;
});
afterAll(async () => {
  await app.close();
});

const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(jwt), ...(payload ? { payload } : {}) });

function webhook(
  type: string,
  object: Record<string, unknown>,
  id = `evt_${randomUUID()}`,
  secret = WHSEC,
) {
  const payload = JSON.stringify({
    id,
    object: 'event',
    api_version: '2026-11-18.endive',
    created: 1764650000,
    type,
    data: { object },
  });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  return app.inject({
    method: 'POST',
    url: '/api/stripe/webhook',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    payload,
  });
}

async function startTopUp(amountCents: number): Promise<string> {
  const res = await call('POST', '/api/billing/checkout', { amountCents });
  expect(res.statusCode).toBe(200);
  return res.json<{ url: string }>().url.split('/').pop() ?? '';
}
const pay = (sessionId: string) => {
  const s = fake.sessions.get(sessionId);
  if (s) s.paymentStatus = 'paid';
};
const balance = () => ledgerBalance(db, accountId);

describe('checkout', () => {
  it('creates a top-up Checkout Session (customer created once) and returns its URL', async () => {
    const res = await call('POST', '/api/billing/checkout', { amountCents: 2_500 });
    expect(res.json<{ url: string }>().url).toMatch(/^https:\/\/checkout\.stripe\.test\/cs_test_/);
    await call('POST', '/api/billing/checkout', { amountCents: 1_000 });
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.stripeCustomerId).toMatch(/^cus_/);
    expect(fake.customers.filter((c) => c.startsWith(`cus_${accountId.slice(0, 8)}`))).toHaveLength(
      1,
    );
    expect(await db.auditLog.count({ where: { action: 'billing.checkout_created' } })).toBe(2);
  });

  it('validates the amount', async () => {
    expect(
      errorOf(await call('POST', '/api/billing/checkout', { amountCents: 100 })).message,
    ).toMatch(/Minimum top-up is \$5\.00/);
    expect(
      errorOf(await call('POST', '/api/billing/checkout', { amountCents: 200_000 })).message,
    ).toMatch(/Maximum/);
    expect((await call('POST', '/api/billing/checkout', { amountCents: 12.5 })).statusCode).toBe(
      400,
    );
  });

  it('starts a subscription checkout and a billing portal session', async () => {
    expect((await call('POST', '/api/billing/subscription', { plan: 'pro' })).statusCode).toBe(200);
    expect(errorOf(await call('POST', '/api/billing/subscription', { plan: 'team' })).code).toBe(
      'plan_unavailable',
    );
    expect((await call('POST', '/api/billing/portal')).json()).toEqual({
      url: 'https://billing.stripe.test/portal',
    });
  });

  it('reports Stripe outages as a structured 502 without leaking internals', async () => {
    fake.state.failNext = true;
    const res = await call('POST', '/api/billing/checkout', { amountCents: 1_000 });
    expect(res.statusCode).toBe(502);
    const err = errorOf(res);
    expect(err.code).toBe('payment_provider_error');
    expect(err.message).toMatch(/haven't been charged/);
    expect(res.body).not.toContain('ENOTFOUND');
  });

  it('returns 503 when billing is not configured', async () => {
    const plain = await buildTestApp();
    try {
      const res = await plain.app.inject({
        method: 'POST',
        url: '/api/billing/checkout',
        headers: bearer(jwt),
        payload: { amountCents: 1_000 },
      });
      expect(errorOf(res).code).toBe('billing_unavailable');
      const hook = await plain.app.inject({
        method: 'POST',
        url: '/api/stripe/webhook',
        payload: {},
      });
      expect(hook.statusCode).toBe(503);
    } finally {
      await plain.app.close();
    }
  });
});

describe('Stripe webhook', () => {
  it('rejects missing and invalid signatures', async () => {
    const unsigned = await app.inject({
      method: 'POST',
      url: '/api/stripe/webhook',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(errorOf(unsigned).code).toBe('invalid_signature');
    const forged = await webhook(
      'checkout.session.completed',
      { id: 'cs_x' },
      'evt_forged',
      'whsec_wrong',
    );
    expect(forged.statusCode).toBe(400);
    expect(await db.stripeEvent.count()).toBe(0);
  });

  it('credits a paid top-up once, and updates the cached balance', async () => {
    const id = await startTopUp(2_500);
    pay(id);
    const res = await webhook('checkout.session.completed', { id });
    expect(res.json()).toEqual({ received: true, result: 'processed' });
    expect(await balance()).toBe(25_000_000n);
    const entry = await db.ledgerEntry.findFirstOrThrow({ where: { type: 'topup' } });
    expect(entry).toMatchObject({
      idempotencyKey: `topup:${id}`,
      refId: `pi_${id}`,
      amountMicros: 25_000_000n,
    });
    // The Redis balance cache (if present) sees the credit too.
    const h = makeHolds(redis, db);
    expect((await h.place(accountId, 'probe', 25_000_000n, 0n)).ok).toBe(true);
  });

  it('does not double-credit duplicate deliveries, even concurrent ones', async () => {
    const id = await startTopUp(1_000);
    pay(id);
    const first = await webhook('checkout.session.completed', { id }, 'evt_dup');
    const again = await webhook('checkout.session.completed', { id }, 'evt_dup');
    expect(first.json<{ result: string }>().result).toBe('processed');
    expect(again.json<{ result: string }>().result).toBe('duplicate');

    const id2 = await startTopUp(1_000);
    pay(id2);
    const burst = await Promise.all(
      Array.from({ length: 6 }, () =>
        webhook('checkout.session.completed', { id: id2 }, 'evt_burst'),
      ),
    );
    expect(burst.every((r) => r.statusCode === 200)).toBe(true);
    expect(await balance()).toBe(20_000_000n);
  });

  it('does not double-credit two different events for the same session', async () => {
    const id = await startTopUp(1_000);
    pay(id);
    await webhook('checkout.session.completed', { id });
    await webhook('checkout.session.async_payment_succeeded', { id });
    expect(await db.ledgerEntry.count({ where: { type: 'topup' } })).toBe(1);
  });

  it('waits for delayed payments (unpaid session) before crediting', async () => {
    const id = await startTopUp(1_000);
    await webhook('checkout.session.completed', { id });
    expect(await balance()).toBe(0n);
    pay(id);
    await webhook('checkout.session.async_payment_succeeded', { id });
    expect(await balance()).toBe(10_000_000n);
  });

  it('syncs the plan from subscription events (fetching current state)', async () => {
    fake.subscriptions.set('sub_1', {
      id: 'sub_1',
      status: 'active',
      customerId: 'cus_x',
      priceId: PRICE_PRO,
      currentPeriodEnd: new Date('2027-01-02T00:00:00Z'),
      metadata: { accountId },
    });
    await webhook('customer.subscription.created', { id: 'sub_1' });
    const summary = await call('GET', '/api/billing/summary');
    expect(summary.json()).toMatchObject({
      data: {
        plan: 'pro',
        subscriptionStatus: 'active',
        currentPeriodEnd: '2027-01-02T00:00:00.000Z',
      },
    });

    // A stale "updated" event arriving late still applies the subscription's current state.
    const sub = fake.subscriptions.get('sub_1');
    if (sub) sub.status = 'canceled';
    await webhook('customer.subscription.updated', { id: 'sub_1' });
    expect((await call('GET', '/api/billing/summary')).json()).toMatchObject({
      data: { plan: 'free', subscriptionStatus: 'canceled' },
    });
  });

  it('applies partial and full refunds of a top-up exactly once', async () => {
    const id = await startTopUp(2_500);
    pay(id);
    await webhook('checkout.session.completed', { id });
    const charge = (refunded: number) => ({
      id: 'ch_1',
      object: 'charge',
      payment_intent: `pi_${id}`,
      amount_refunded: refunded,
    });
    await webhook('charge.refunded', charge(1_000));
    expect(await balance()).toBe(15_000_000n);
    await webhook('charge.refunded', charge(1_000)); // a second event for the same refund
    expect(await balance()).toBe(15_000_000n);
    await webhook('charge.refunded', charge(2_500));
    expect(await balance()).toBe(0n);
    // Refunds of anything other than a top-up don't touch the balance.
    await webhook('charge.refunded', {
      id: 'ch_2',
      object: 'charge',
      payment_intent: 'pi_invoice',
      amount_refunded: 500,
    });
    expect(await balance()).toBe(0n);
  });

  it('records but ignores other event types', async () => {
    const res = await webhook('customer.created', { id: 'cus_1' });
    expect(res.json()).toEqual({ received: true, result: 'ignored' });
    expect(await db.stripeEvent.count()).toBe(1);
  });
});

describe('billing summary and ledger', () => {
  it('reports balance, holds, spend and plan options; lists the ledger newest first', async () => {
    const id = await startTopUp(1_000);
    pay(id);
    await webhook('checkout.session.completed', { id });
    await db.ledgerEntry.create({
      data: {
        idempotencyKey: 'u1',
        accountId,
        type: 'usage',
        amountMicros: -250_000n,
        description: 'test/echo',
      },
    });

    const summary = await call('GET', '/api/billing/summary');
    expect(summary.json()).toMatchObject({
      data: {
        balanceMicros: '9750000',
        heldMicros: '0',
        plan: 'free',
        billing: {
          enabled: true,
          topupPresetsCents: [1_000, 2_500, 10_000],
          topupMinCents: 500,
          plans: { pro: true, team: false },
        },
      },
    });
    const ledger = await call('GET', '/api/billing/ledger');
    const rows = ledger.json<{ data: { type: string; amountMicros: string }[] }>().data;
    expect(rows.map((r) => [r.type, r.amountMicros])).toEqual([
      ['usage', '-250000'],
      ['topup', '10000000'],
    ]);
  });
});
