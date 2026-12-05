import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import type { Holds } from '../../billing/holds.js';
import { ledgerBalance } from '../../billing/ledger.js';
import type { Payments } from '../../billing/payments.js';
import { handleStripeEvent } from '../../billing/webhooks.js';
import type { Env } from '../../config/env.js';
import { audit } from '../../lib/audit.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import { DEFAULT_SETTINGS } from '../byok/state.js';

export interface BillingDeps {
  env: Env;
  db: Db;
  holds: Holds;
  guards: AuthGuards;
  /** null when Stripe isn't configured. */
  payments: Payments | null;
}

/** Preset top-up amounts shown in the dashboard (US cents). */
export const TOPUP_PRESETS_CENTS = [1_000, 2_500, 10_000];

const unavailable = () =>
  new AppError(503, 'api_error', 'Billing is not configured on this server yet.', {
    code: 'billing_unavailable',
  });

export function billingRoutes(app: FastifyInstance, deps: BillingDeps): void {
  const preHandler = [deps.guards.requireUser, deps.guards.requireMfa];
  const accountOf = async (req: FastifyRequest) =>
    (await ensureUserAndAccount(deps.db, authOf(req))).account;

  async function customerFor(
    req: FastifyRequest,
    payments: Payments,
  ): Promise<{ accountId: string; customerId: string }> {
    const { account, user } = await ensureUserAndAccount(deps.db, authOf(req));
    if (account.stripeCustomerId)
      return { accountId: account.id, customerId: account.stripeCustomerId };
    const customerId = await payments.createCustomer({ email: user.email, accountId: account.id });
    // Another request may have set it concurrently; keep whichever landed first.
    await deps.db.account.updateMany({
      where: { id: account.id, stripeCustomerId: null },
      data: { stripeCustomerId: customerId },
    });
    const fresh = await deps.db.account.findUniqueOrThrow({
      where: { id: account.id },
      select: { stripeCustomerId: true },
    });
    return { accountId: account.id, customerId: fresh.stripeCustomerId ?? customerId };
  }

  const returnUrl = (path: string) => `${deps.env.WEB_ORIGIN.replace(/\/+$/, '')}${path}`;

  app.get('/api/billing/summary', { preHandler }, async (req) => {
    const account = await accountOf(req);
    const now = Date.now();
    const dayStart = new Date(now - 24 * 3600 * 1000);
    const monthStart = new Date(now - 30 * 24 * 3600 * 1000);
    const [balance, held, settings, today, month] = await Promise.all([
      ledgerBalance(deps.db, account.id),
      deps.holds.heldMicros(account.id),
      deps.db.accountSettings.findUnique({ where: { accountId: account.id } }),
      deps.db.usageEvent.aggregate({
        where: { accountId: account.id, createdAt: { gte: dayStart } },
        _sum: { priceMicros: true },
        _count: true,
      }),
      deps.db.usageEvent.aggregate({
        where: { accountId: account.id, createdAt: { gte: monthStart } },
        _sum: { priceMicros: true },
        _count: true,
      }),
    ]);
    const s = settings ?? { ...DEFAULT_SETTINGS, subscriptionStatus: null, currentPeriodEnd: null };
    return {
      data: {
        // Money as strings of integer micro-dollars (no floats on the wire either).
        balanceMicros: balance.toString(),
        heldMicros: held.toString(),
        creditLimitMicros: account.creditLimitMicros.toString(),
        spend24hMicros: (today._sum.priceMicros ?? 0n).toString(),
        spend30dMicros: (month._sum.priceMicros ?? 0n).toString(),
        requests24h: today._count,
        requests30d: month._count,
        plan: s.plan,
        subscriptionStatus: s.subscriptionStatus,
        currentPeriodEnd: s.currentPeriodEnd,
        billing: {
          enabled: deps.payments !== null,
          topupPresetsCents: TOPUP_PRESETS_CENTS,
          topupMinCents: deps.env.TOPUP_MIN_CENTS,
          topupMaxCents: deps.env.TOPUP_MAX_CENTS,
          plans: {
            pro: Boolean(deps.env.STRIPE_PRICE_PRO),
            team: Boolean(deps.env.STRIPE_PRICE_TEAM),
          },
        },
      },
    };
  });

  app.get('/api/billing/ledger', { preHandler }, async (req) => {
    const { cursor } = z.object({ cursor: z.uuid().optional() }).parse(req.query);
    const account = await accountOf(req);
    const rows = await deps.db.ledgerEntry.findMany({
      where: { accountId: account.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 51,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, 50);
    return {
      data: page.map((r) => ({
        id: r.id,
        type: r.type,
        amountMicros: r.amountMicros.toString(),
        description: r.description,
        createdAt: r.createdAt,
      })),
      nextCursor: rows.length > 50 ? (page.at(-1)?.id ?? null) : null,
    };
  });

  app.post('/api/billing/checkout', { preHandler }, async (req) => {
    const payments = deps.payments;
    if (!payments) throw unavailable();
    const { amountCents } = z
      .object({
        amountCents: z
          .number()
          .int('Amount must be whole cents')
          .min(
            deps.env.TOPUP_MIN_CENTS,
            `Minimum top-up is $${(deps.env.TOPUP_MIN_CENTS / 100).toFixed(2)}`,
          )
          .max(
            deps.env.TOPUP_MAX_CENTS,
            `Maximum top-up is $${(deps.env.TOPUP_MAX_CENTS / 100).toFixed(2)}`,
          ),
      })
      .parse(req.body);
    const { accountId, customerId } = await customerFor(req, payments);
    const session = await payments.createTopUpCheckout({
      customerId,
      accountId,
      amountCents,
      successUrl: returnUrl('/dashboard/billing?checkout=success'),
      cancelUrl: returnUrl('/dashboard/billing?checkout=cancelled'),
    });
    await audit(deps.db, req, {
      action: 'billing.checkout_created',
      accountId,
      target: session.id,
      meta: { amountCents },
    });
    return { url: session.url };
  });

  app.post('/api/billing/subscription', { preHandler }, async (req) => {
    const payments = deps.payments;
    if (!payments) throw unavailable();
    const { plan } = z.object({ plan: z.enum(['pro', 'team']) }).parse(req.body);
    const priceId = plan === 'pro' ? deps.env.STRIPE_PRICE_PRO : deps.env.STRIPE_PRICE_TEAM;
    if (!priceId)
      throw new AppError(503, 'api_error', `The ${plan} plan isn't available yet.`, {
        code: 'plan_unavailable',
      });
    const { accountId, customerId } = await customerFor(req, payments);
    const session = await payments.createSubscriptionCheckout({
      customerId,
      accountId,
      plan,
      priceId,
      successUrl: returnUrl('/dashboard/billing?subscription=success'),
      cancelUrl: returnUrl('/dashboard/billing?subscription=cancelled'),
    });
    await audit(deps.db, req, {
      action: 'billing.subscription_checkout_created',
      accountId,
      target: session.id,
      meta: { plan },
    });
    return { url: session.url };
  });

  app.post('/api/billing/portal', { preHandler }, async (req) => {
    const payments = deps.payments;
    if (!payments) throw unavailable();
    const { customerId } = await customerFor(req, payments);
    return payments.createPortal({ customerId, returnUrl: returnUrl('/dashboard/billing') });
  });

  // Stripe webhook: needs the raw body for signature verification, so it lives in its own
  // scope with a buffer JSON parser.
  void app.register((scope, _opts, registered) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body);
    });
    scope.post('/api/stripe/webhook', async (req, reply) => {
      const payments = deps.payments;
      if (!payments || !deps.env.STRIPE_WEBHOOK_SECRET) throw unavailable();
      const signature = req.headers['stripe-signature'];
      if (typeof signature !== 'string' || !Buffer.isBuffer(req.body)) {
        throw new AppError(400, 'invalid_request_error', 'Missing Stripe signature', {
          code: 'invalid_signature',
        });
      }
      let event;
      try {
        event = payments.constructEvent(req.body, signature);
      } catch {
        throw new AppError(400, 'invalid_request_error', 'Invalid Stripe signature', {
          code: 'invalid_signature',
        });
      }
      const result = await handleStripeEvent(
        { db: deps.db, holds: deps.holds, payments, env: deps.env, log: req.log },
        event,
      );
      req.log.info({ stripeEvent: event.id, type: event.type, result }, 'stripe webhook');
      return reply.send({ received: true, result });
    });
    registered();
  });
}
