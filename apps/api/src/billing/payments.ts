import Stripe from 'stripe';
import { AppError } from '../lib/errors.js';

/**
 * The parts of Stripe Nacre uses, behind an interface so tests can substitute a fake while
 * still verifying real webhook signatures. Built from Stripe's current docs (fetched
 * 2026-12-02): https://docs.stripe.com/api/checkout/sessions/create.md,
 * https://docs.stripe.com/checkout/fulfillment.md, https://docs.stripe.com/webhooks.md,
 * https://docs.stripe.com/webhooks/signature.md. SDK stripe@23.2.0 (API 2026-11-18.endive).
 */
export interface CheckoutSessionInfo {
  id: string;
  /** 'payment' | 'setup' | 'subscription' (Stripe may add values). */
  mode: string;
  /** 'paid' | 'unpaid' | 'no_payment_required' (Stripe may add values). */
  paymentStatus: string;
  amountTotal: number | null;
  currency: string | null;
  clientReferenceId: string | null;
  customerId: string | null;
  paymentIntentId: string | null;
  metadata: Record<string, string>;
}

export interface SubscriptionInfo {
  id: string;
  status: string;
  customerId: string;
  priceId: string | null;
  currentPeriodEnd: Date | null;
  metadata: Record<string, string>;
}

export interface Payments {
  createCustomer(input: { email: string; accountId: string }): Promise<string>;
  createTopUpCheckout(input: {
    customerId: string;
    accountId: string;
    amountCents: number;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ id: string; url: string }>;
  createSubscriptionCheckout(input: {
    customerId: string;
    accountId: string;
    plan: 'pro' | 'team';
    priceId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ id: string; url: string }>;
  createPortal(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  retrieveCheckoutSession(id: string): Promise<CheckoutSessionInfo>;
  retrieveSubscription(id: string): Promise<SubscriptionInfo>;
  /** Verify the Stripe-Signature header over the raw body; throws if invalid. */
  constructEvent(rawBody: Buffer, signature: string): Stripe.Event;
}

const idOf = (v: string | { id: string } | null | undefined): string | null =>
  v == null ? null : typeof v === 'string' ? v : v.id;

export function toSessionInfo(s: Stripe.Checkout.Session): CheckoutSessionInfo {
  return {
    id: s.id,
    mode: s.mode,
    paymentStatus: s.payment_status,
    amountTotal: s.amount_total,
    currency: s.currency,
    clientReferenceId: s.client_reference_id,
    customerId: idOf(s.customer),
    paymentIntentId: idOf(s.payment_intent),
    metadata: s.metadata ?? {},
  };
}

export function toSubscriptionInfo(s: Stripe.Subscription): SubscriptionInfo {
  const item = s.items.data[0];
  return {
    id: s.id,
    status: s.status,
    customerId: idOf(s.customer) ?? '',
    priceId: item?.price.id ?? null,
    currentPeriodEnd: item ? new Date(item.current_period_end * 1000) : null,
    metadata: s.metadata,
  };
}

/**
 * Turn any failure of a Stripe API call into a structured 502 for the client (rule 8). The
 * original error stays as `cause`, so it is logged server-side but never shown to users.
 * None of these calls move money, so "you haven't been charged" is always true.
 */
export function paymentProviderError(cause: unknown): AppError {
  return new AppError(
    502,
    'api_error',
    "We couldn't reach our payment provider. You haven't been charged — please try again in a moment.",
    { code: 'payment_provider_error', cause },
  );
}

async function viaStripe<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw paymentProviderError(e);
  }
}

export function createStripePayments(
  secretKey: string,
  webhookSecret: string | undefined,
  /** Dev/test only (env STRIPE_API_BASE): a local Stripe mock. */
  apiBase?: string,
): Payments {
  const base = apiBase ? new URL(apiBase) : null;
  // Rule 8: every external call has a timeout and safe retries (the SDK sends idempotency
  // keys on retried POSTs).
  const stripe = new Stripe(secretKey, {
    maxNetworkRetries: 2,
    timeout: 20_000,
    ...(base
      ? {
          host: base.hostname,
          port: base.port || (base.protocol === 'https:' ? '443' : '80'),
          protocol: base.protocol === 'https:' ? ('https' as const) : ('http' as const),
        }
      : {}),
  });
  return {
    createCustomer: ({ email, accountId }) =>
      viaStripe(async () => (await stripe.customers.create({ email, metadata: { accountId } })).id),
    createTopUpCheckout: ({ customerId, accountId, amountCents, successUrl, cancelUrl }) =>
      viaStripe(async () => {
        const s = await stripe.checkout.sessions.create({
          mode: 'payment',
          customer: customerId,
          client_reference_id: accountId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: amountCents,
                product_data: { name: 'Erica CFO Labs credits' },
              },
            },
          ],
          metadata: { accountId, kind: 'topup' },
          payment_intent_data: { metadata: { accountId, kind: 'topup' } },
          success_url: successUrl,
          cancel_url: cancelUrl,
        });
        if (!s.url) throw new Error('Stripe returned a Checkout Session without a URL');
        return { id: s.id, url: s.url };
      }),
    createSubscriptionCheckout: ({ customerId, accountId, plan, priceId, successUrl, cancelUrl }) =>
      viaStripe(async () => {
        const s = await stripe.checkout.sessions.create({
          mode: 'subscription',
          customer: customerId,
          client_reference_id: accountId,
          line_items: [{ price: priceId, quantity: 1 }],
          metadata: { accountId, kind: 'subscription', plan },
          subscription_data: { metadata: { accountId, plan } },
          success_url: successUrl,
          cancel_url: cancelUrl,
        });
        if (!s.url) throw new Error('Stripe returned a Checkout Session without a URL');
        return { id: s.id, url: s.url };
      }),
    createPortal: ({ customerId, returnUrl }) =>
      viaStripe(async () => {
        const p = await stripe.billingPortal.sessions.create({
          customer: customerId,
          return_url: returnUrl,
        });
        return { url: p.url };
      }),
    retrieveCheckoutSession: (id) =>
      viaStripe(async () => toSessionInfo(await stripe.checkout.sessions.retrieve(id))),
    retrieveSubscription: (id) =>
      viaStripe(async () => toSubscriptionInfo(await stripe.subscriptions.retrieve(id))),
    constructEvent(rawBody, signature) {
      if (!webhookSecret) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
      return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    },
  };
}
