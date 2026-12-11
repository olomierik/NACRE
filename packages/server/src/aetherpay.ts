/**
 * createAetherPay(): one place to configure how an API gets paid.
 *
 *   const aether = createAetherPay({ payTo: { evm: '0x…' }, networks: ['eip155:84532'] });
 *   app.use(aetherpayExpress(aether, { 'GET /weather': { price: '$0.01' } }));
 *
 * Two facilitator modes:
 * - direct (default): the Smart Facilitator Router runs in-process across the configured
 *   facilitators; with an apiKey, payment events are reported to AetherPay in the background.
 * - hosted: AetherPay's API is the facilitator (it runs the router and records events).
 */
import {
  DEFAULT_NETWORK,
  noopLogger,
  resolveNetwork,
  type Logger,
  type SellerEvent,
} from '@aetherpay/core';
import {
  SmartFacilitatorRouter,
  X402_ORG_FACILITATOR,
  paymentKey,
  type FacilitatorEndpoint,
  type RoutingStrategy,
  type RoutingWeights,
} from '@aetherpay/router';
import {
  HTTPFacilitatorClient,
  x402HTTPResourceServer,
  x402ResourceServer,
  type FacilitatorClient,
  type RouteConfig,
  type RoutesConfig,
} from '@x402/core/server';
import type { DeepReadonly, PaymentPayload, PaymentRequirements, Price } from '@x402/core/types';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { ExactSvmScheme } from '@x402/svm/exact/server';
import { EventReporter } from './reporter.js';

export interface PayTo {
  /** Receiving address on EVM chains. */
  evm?: string;
  /** Receiving address on Solana. */
  svm?: string;
}

export interface AetherPayOptions {
  /** Where payments go: one address (EVM) or one per chain family. */
  payTo: string | PayTo;
  /** CAIP-2 ids or slugs accepted by default (default: Base Sepolia). */
  networks?: string[];
  /** Facilitators for the in-process router (default: x402.org testnet facilitator). */
  facilitators?: FacilitatorEndpoint[];
  strategy?: RoutingStrategy | RoutingWeights;
  /** Project server key (`ap_sk_...`): enables analytics, webhooks and hosted mode. */
  apiKey?: string;
  /** AetherPay API base URL. Defaults to the AETHERPAY_API_URL environment variable. */
  apiUrl?: string;
  /** Use AetherPay's hosted facilitator router instead of the in-process one. */
  hosted?: boolean;
  /** Default max seconds a signed authorization stays valid (x402 maxTimeoutSeconds). */
  maxTimeoutSeconds?: number;
  logger?: Logger;
  fetch?: typeof fetch;
}

/** A paid route: a USD price (USDC) or an explicit asset amount, plus optional overrides. */
export interface PaidRoute {
  /** `"$0.01"`, `0.01`, or `{ asset, amount }` in atomic units. */
  price: Price;
  description?: string;
  mimeType?: string;
  /** Override the default networks for this route. */
  networks?: string[];
  payTo?: string | PayTo;
  maxTimeoutSeconds?: number;
}

/** Route table: `"GET /path"` → PaidRoute, or a raw x402 RouteConfig (has `accepts`). */
export type AetherPayRoutes = Record<string, PaidRoute | RouteConfig>;

export interface AetherPay {
  readonly resourceServer: x402ResourceServer;
  /** The in-process router (undefined in hosted mode). */
  readonly router: SmartFacilitatorRouter | undefined;
  readonly networks: readonly string[];
  /** Converts AetherPay routes to the x402 route format. */
  toRoutes(routes: AetherPayRoutes): RoutesConfig;
  toRoute(route: PaidRoute | RouteConfig): RouteConfig;
  httpServer(routes: AetherPayRoutes | PaidRoute | RouteConfig): x402HTTPResourceServer;
  /** Sends queued analytics events (call on shutdown). */
  flush(): Promise<void>;
}

export function createAetherPay(opts: AetherPayOptions): AetherPay {
  const log = opts.logger ?? noopLogger;
  const networks = (opts.networks ?? [DEFAULT_NETWORK]).map(resolveNetwork);
  if (networks.length === 0) throw new Error('At least one network is required');
  const apiUrl = opts.apiUrl ?? process.env.AETHERPAY_API_URL;
  if ((opts.hosted || opts.apiKey) && !apiUrl) {
    throw new Error('Set apiUrl (or AETHERPAY_API_URL) when using an AetherPay apiKey');
  }
  if (opts.hosted && !opts.apiKey) throw new Error('Hosted mode needs an apiKey');
  const defaultPayTo = normalizePayTo(opts.payTo);
  for (const n of networks) payToFor(defaultPayTo, n); // fail fast on missing addresses

  let router: SmartFacilitatorRouter | undefined;
  let facilitator: FacilitatorClient;
  if (opts.hosted && opts.apiKey && apiUrl) {
    const key = opts.apiKey;
    const auth = { Authorization: `Bearer ${key}` };
    facilitator = new HTTPFacilitatorClient({
      url: `${apiUrl.replace(/\/+$/, '')}/facilitator`,
      createAuthHeaders: () => Promise.resolve({ verify: auth, settle: auth, supported: auth }),
    });
  } else {
    router = new SmartFacilitatorRouter({
      facilitators: opts.facilitators ?? [X402_ORG_FACILITATOR],
      ...(opts.strategy ? { strategy: opts.strategy } : {}),
      logger: log,
    });
    facilitator = router;
  }

  const resourceServer = new x402ResourceServer(facilitator);
  const families = new Set(networks.map((n) => n.split(':')[0]));
  if (families.has('eip155')) resourceServer.register('eip155:*', new ExactEvmScheme());
  if (families.has('solana')) resourceServer.register('solana:*', new ExactSvmScheme());

  let reporter: EventReporter | undefined;
  if (opts.apiKey && apiUrl && !opts.hosted) {
    reporter = new EventReporter({
      apiUrl,
      apiKey: opts.apiKey,
      logger: log,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    attachReporting(resourceServer, reporter, router);
  }

  const toRoute = (route: PaidRoute | RouteConfig): RouteConfig => {
    if ('accepts' in route) return route;
    const nets = (route.networks ?? networks).map(resolveNetwork);
    const payTo = route.payTo ? normalizePayTo(route.payTo) : defaultPayTo;
    const timeout = route.maxTimeoutSeconds ?? opts.maxTimeoutSeconds;
    return {
      accepts: nets.map((network) => ({
        scheme: 'exact',
        network,
        payTo: payToFor(payTo, network),
        price: route.price,
        ...(timeout ? { maxTimeoutSeconds: timeout } : {}),
      })),
      ...(route.description ? { description: route.description } : {}),
      ...(route.mimeType ? { mimeType: route.mimeType } : {}),
    };
  };

  return {
    resourceServer,
    router,
    networks,
    toRoute,
    toRoutes: (routes) =>
      Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, toRoute(v)])),
    httpServer(routes) {
      const compiled =
        'accepts' in routes || 'price' in routes
          ? toRoute(routes as PaidRoute | RouteConfig)
          : Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, toRoute(v)]));
      return new x402HTTPResourceServer(resourceServer, compiled);
    },
    flush: () => reporter?.flush() ?? Promise.resolve(),
  };
}

function normalizePayTo(p: string | PayTo): PayTo {
  if (typeof p !== 'string') return p;
  return p.startsWith('0x') ? { evm: p } : { svm: p };
}

function payToFor(p: PayTo, network: string): string {
  const addr = network.startsWith('eip155:')
    ? p.evm
    : network.startsWith('solana:')
      ? p.svm
      : undefined;
  if (!addr) throw new Error(`No payTo address configured for ${network}`);
  return addr;
}

type Ctx = {
  paymentPayload: DeepReadonly<PaymentPayload>;
  requirements: DeepReadonly<PaymentRequirements>;
};

function attachReporting(
  server: x402ResourceServer,
  reporter: EventReporter,
  router: SmartFacilitatorRouter | undefined,
): void {
  const base = (ctx: Ctx, type: SellerEvent['type']): SellerEvent => {
    const payload = ctx.paymentPayload as PaymentPayload;
    const facilitatorId = router?.facilitatorFor(payload);
    return {
      type,
      occurredAt: new Date().toISOString(),
      resource: (payload.resource?.url ?? '').slice(0, 2048),
      scheme: ctx.requirements.scheme,
      network: ctx.requirements.network,
      asset: ctx.requirements.asset,
      amount: ctx.requirements.amount,
      payTo: ctx.requirements.payTo,
      paymentId: paymentKey(payload),
      ...(facilitatorId ? { facilitatorId } : {}),
    };
  };
  server.onAfterVerify((ctx) => {
    reporter.push({
      ...base(ctx, 'payment.verified'),
      ...(ctx.result.payer ? { payer: ctx.result.payer } : {}),
    });
    return Promise.resolve();
  });
  server.onVerifyFailure((ctx) => {
    reporter.push({
      ...base(ctx, 'payment.verify_failed'),
      errorReason: ctx.error.message.slice(0, 500),
    });
    return Promise.resolve();
  });
  server.onAfterSettle((ctx) => {
    reporter.push({
      ...base(ctx, 'payment.settled'),
      ...(ctx.result.payer ? { payer: ctx.result.payer } : {}),
      ...(ctx.result.transaction ? { transaction: ctx.result.transaction } : {}),
    });
    return Promise.resolve();
  });
  server.onSettleFailure((ctx) => {
    reporter.push({ ...base(ctx, 'payment.failed'), errorReason: ctx.error.message.slice(0, 500) });
    return Promise.resolve();
  });
}
