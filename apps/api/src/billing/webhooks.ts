import type { FastifyBaseLogger } from 'fastify';
import type Stripe from 'stripe';
import type { Env } from '../config/env.js';
import { Prisma, type Plan } from '../generated/prisma/client.js';
import type { Db } from '../lib/db.js';
import type { Holds } from './holds.js';
import { appendLedger } from './ledger.js';
import type { Payments } from './payments.js';

export interface WebhookDeps {
  db: Db;
  holds: Holds;
  payments: Payments;
  env: Env;
  log: FastifyBaseLogger;
}

/** Stripe amounts are in cents; the ledger is in micro-dollars. */
export const centsToMicros = (cents: number) => BigInt(cents) * 10_000n;

/** Subscription statuses that keep the paid plan (past_due = grace while Stripe retries). */
const PAID_STATUSES = new Set(['active', 'trialing', 'past_due']);

function planForPrice(priceId: string | null, env: Env): Plan | null {
  if (priceId && priceId === env.STRIPE_PRICE_PRO) return 'pro';
  if (priceId && priceId === env.STRIPE_PRICE_TEAM) return 'team';
  return null;
}

/**
 * Process one verified Stripe event. Stripe may deliver an event more than once, out of
 * order, or as two distinct events for the same object (https://docs.stripe.com/webhooks.md
 * "Handle duplicate events", "Event ordering"), so:
 * - each event id is recorded once (StripeEvent), in the same transaction as its effects;
 * - money effects are keyed by the underlying object (Checkout Session, charge), not the event;
 * - Checkout Sessions and subscriptions are re-fetched from the API for their current state.
 */
export async function handleStripeEvent(
  deps: WebhookDeps,
  event: Stripe.Event,
): Promise<'processed' | 'duplicate' | 'ignored'> {
  if (
    await deps.db.stripeEvent.findUnique({
      where: { stripeEventId: event.id },
      select: { id: true },
    })
  ) {
    return 'duplicate';
  }

  // Fetch current state before opening a transaction (no network calls inside it).
  let effect: (
    tx: Prisma.TransactionClient,
  ) => Promise<{ creditAccountId?: string; creditMicros?: bigint }>;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      // Fulfillment per https://docs.stripe.com/checkout/fulfillment.md: retrieve the session
      // and only fulfil when payment_status isn't "unpaid".
      const session = await deps.payments.retrieveCheckoutSession(event.data.object.id);
      effect = async (tx) => {
        if (session.customerId && session.clientReferenceId) {
          await tx.account.updateMany({
            where: { id: session.clientReferenceId, stripeCustomerId: null },
            data: { stripeCustomerId: session.customerId },
          });
        }
        if (session.mode !== 'payment' || session.metadata.kind !== 'topup') return {};
        if (session.paymentStatus === 'unpaid') return {};
        const accountId = session.clientReferenceId;
        if (!accountId || session.currency !== 'usd' || session.amountTotal == null) {
          deps.log.error(
            { sessionId: session.id },
            'stripe: top-up session missing account, USD amount',
          );
          return {};
        }
        const account = await tx.account.findUnique({
          where: { id: accountId },
          select: { id: true },
        });
        if (!account) {
          deps.log.error({ sessionId: session.id }, 'stripe: top-up for unknown account');
          return {};
        }
        const micros = centsToMicros(session.amountTotal);
        const { created } = await appendLedger(tx, {
          idempotencyKey: `topup:${session.id}`,
          accountId,
          type: 'topup',
          amountMicros: micros,
          // The PaymentIntent links later refunds back to this top-up.
          refId: session.paymentIntentId ?? session.id,
          description: 'Credit top-up',
        });
        return created ? { creditAccountId: accountId, creditMicros: micros } : {};
      };
      break;
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const sub = await deps.payments.retrieveSubscription(event.data.object.id);
      effect = async (tx) => {
        const accountId =
          sub.metadata.accountId ??
          (
            await tx.account.findUnique({
              where: { stripeCustomerId: sub.customerId },
              select: { id: true },
            })
          )?.id;
        if (!accountId) {
          deps.log.error({ subscriptionId: sub.id }, 'stripe: subscription for unknown account');
          return {};
        }
        const paidPlan = planForPrice(sub.priceId, deps.env);
        const plan: Plan = paidPlan && PAID_STATUSES.has(sub.status) ? paidPlan : 'free';
        const data = {
          plan,
          stripeSubscriptionId: sub.id,
          subscriptionStatus: sub.status,
          currentPeriodEnd: sub.currentPeriodEnd,
        };
        await tx.accountSettings.upsert({
          where: { accountId },
          create: { accountId, ...data },
          update: data,
        });
        await tx.auditLog.create({
          data: {
            action: 'billing.plan_changed',
            accountId,
            target: sub.id,
            meta: { plan, status: sub.status },
            ip: 'stripe',
          },
        });
        return {};
      };
      break;
    }

    case 'charge.refunded': {
      const charge = event.data.object;
      effect = async (tx) => {
        const pi =
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : charge.payment_intent?.id;
        if (!pi) return {};
        // Only refunds of credit top-ups change the balance (not subscription invoices).
        const topup = await tx.ledgerEntry.findFirst({ where: { type: 'topup', refId: pi } });
        if (!topup?.accountId) return {};
        const already = await tx.ledgerEntry.aggregate({
          where: { type: 'refund', refId: charge.id },
          _sum: { amountMicros: true },
        });
        const refundedMicros = centsToMicros(charge.amount_refunded);
        const delta = refundedMicros + (already._sum.amountMicros ?? 0n); // already is negative
        if (delta <= 0n) return {};
        const { created } = await appendLedger(tx, {
          idempotencyKey: `refund:${charge.id}:${charge.amount_refunded}`,
          accountId: topup.accountId,
          type: 'refund',
          amountMicros: -delta,
          refId: charge.id,
          description: 'Top-up refunded',
        });
        return created ? { creditAccountId: topup.accountId, creditMicros: -delta } : {};
      };
      break;
    }

    default:
      effect = () => Promise.resolve({});
  }

  try {
    const result = await deps.db.$transaction(async (tx) => {
      await tx.stripeEvent.create({ data: { stripeEventId: event.id, type: event.type } });
      return effect(tx);
    });
    if (result.creditAccountId && result.creditMicros) {
      await deps.holds.credit(result.creditAccountId, result.creditMicros);
    }
  } catch (e) {
    // A concurrent delivery of the same event won the race.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 'duplicate';
    throw e;
  }
  return HANDLED.has(event.type) ? 'processed' : 'ignored';
}

const HANDLED = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'charge.refunded',
]);
