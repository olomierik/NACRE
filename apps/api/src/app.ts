import { randomUUID } from 'node:crypto';
import {
  authorizeRequestSchema,
  completeRequestSchema,
  facilitatorObservationSchema,
  microsToDecimal,
  orderRequestSchema,
  parseUsd,
  priceMicros,
  sellerEventBatchSchema,
  MarketBoard,
  compareStrategies,
  runBacktest,
  SeriesCache,
  STRATEGY_IDS,
} from '@aetherpay/core';
import {
  confirmLiveOrder,
  placeOrder,
  PriceSource,
  tradeVaultStatus,
  VaultError,
  viemLiveChain,
  type LiveChain,
  type PrismaClient,
} from '@aetherpay/db';
import { createServer as createMcpServer } from '@aetherpay/mcp';
import { paymentKey } from '@aetherpay/router';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { PaymentPayloadSchema, PaymentRequirementsSchema } from '@x402/core/schemas';
import {
  SettleError,
  VerifyError,
  type PaymentPayload,
  type PaymentRequirements,
} from '@x402/core/types';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { ServiceDirectory } from './services/directory.js';
import { registerPublicRoutes } from './services/public.js';
import { requireApiKey, type AppVariables } from './auth.js';
import type { Logger } from './logger.js';
import { RateLimiter } from './rate-limit.js';
import type { FacilitatorRegistry } from './services/facilitators.js';
import { recordInbound } from './services/inbound.js';
import {
  agentSummary,
  authorizePayment,
  completePayment,
  ConflictError,
  NotFoundError,
} from './services/payments.js';
import { listAgentVaults } from './services/vaults.js';

export interface AppDeps {
  prisma: PrismaClient;
  logger: Logger;
  registry: FacilitatorRegistry;
  authorizationTtlSeconds: number;
  corsOrigins?: string[];
  /** Requests per second per API key (burst = 2x). Default 50. */
  rateLimitPerSecond?: number;
  /** Chainlink price reader for trade vaults (default: public RPC endpoints). */
  prices?: PriceSource;
  /** Public market board (landing page charts). Default: built on `prices`. */
  board?: MarketBoard;
  /** Long oracle histories for backtests. Default: built on `prices`. */
  series?: SeriesCache;
  /** Public URLs (links in agent registration files). Defaults: the production hosts. */
  publicApiUrl?: string;
  dashboardUrl?: string;
  /** Directory of payable x402 services. Default: the curated list in services/directory. */
  directory?: ServiceDirectory;
  /** Arbitrum + Robinhood Chain access for LIVE trade vaults. Default: viem over the public endpoints. */
  live?: LiveChain;
}

type Env = { Variables: AppVariables };

const confirmSchema = z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict();

const backtestQuerySchema = z.object({
  symbol: z.string().regex(/^[A-Za-z0-9.]{1,12}$/),
  strategy: z.enum(STRATEGY_IDS).optional(),
  feeBps: z.coerce.number().int().min(0).max(500).default(10),
});

const HTTP_CODES: Partial<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
};

async function parseBody<T extends z.ZodType>(
  c: { req: { json: () => Promise<unknown> } },
  schema: T,
) {
  let json: unknown;
  try {
    json = await c.req.json();
  } catch {
    throw new HTTPException(400, { message: 'Body must be JSON' });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`)
      .join('; ');
    throw new HTTPException(400, { message: msg, cause: 'VALIDATION' });
  }
  return parsed.data;
}

const facilitatorBody = z.object({
  x402Version: z.number().int().optional(),
  paymentPayload: PaymentPayloadSchema,
  paymentRequirements: PaymentRequirementsSchema,
});

export function createApp(deps: AppDeps): Hono<Env> {
  const { prisma, logger, registry } = deps;
  const app = new Hono<Env>();
  const limiter = new RateLimiter(deps.rateLimitPerSecond ?? 50);
  const prices = deps.prices ?? new PriceSource();
  const board = deps.board ?? new MarketBoard({ rpcUrls: (id) => prices.rpcUrls(id) });
  const series = deps.series ?? new SeriesCache({ rpcUrls: (id) => prices.rpcUrls(id) });
  const live = deps.live ?? viemLiveChain((id) => prices.rpcUrls(id));
  const directory = deps.directory ?? new ServiceDirectory({ prisma });

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id')?.slice(0, 64) ?? randomUUID();
    c.set('requestId', requestId);
    c.header('X-Request-Id', requestId);
    const started = performance.now();
    await next();
    logger.info(
      {
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
        projectId: (c.var as Partial<AppVariables>).auth?.projectId,
      },
      'request',
    );
  });
  app.use('*', secureHeaders());
  app.use('*', bodyLimit({ maxSize: 1024 * 1024 }));
  if (deps.corsOrigins && deps.corsOrigins.length > 0) {
    app.use('/v1/*', cors({ origin: deps.corsOrigins, credentials: false }));
  }

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const code =
        err.cause === 'VALIDATION' ? 'VALIDATION_ERROR' : (HTTP_CODES[err.status] ?? 'ERROR');
      return c.json({ error: { code, message: err.message } }, err.status);
    }
    logger.error({ err, requestId: c.var.requestId }, 'unhandled error');
    return c.json({ error: { code: 'INTERNAL', message: 'Internal error' } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));

  const rateLimit = async (c: { var: AppVariables }, next: () => Promise<void>) => {
    if (!limiter.take(c.var.auth.apiKeyId))
      throw new HTTPException(429, { message: 'Too many requests' });
    await next();
  };

  app.get('/health', (c) => c.json({ ok: true }));

  // Public, read-only: featured markets' last Chainlink updates (no account data).
  app.get('/v1/public/board', async (c) => {
    const snap = await board.snapshot();
    c.header('Cache-Control', 'public, max-age=30');
    return c.json(snap);
  });

  // Public: ~180 days of a market's real oracle rounds (for charts and backtests).
  app.get('/v1/public/series/:symbol', async (c) => {
    const snap = await series.get(c.req.param('symbol'));
    if (!snap) throw new HTTPException(404, { message: 'No history for this market right now' });
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(snap);
  });

  // Public: metrics, agent leaderboard and profiles (ERC-8004 files), status.
  registerPublicRoutes(app, {
    prisma,
    ...(deps.publicApiUrl ? { apiUrl: deps.publicApiUrl } : {}),
    ...(deps.dashboardUrl ? { dashboardUrl: deps.dashboardUrl } : {}),
    // Base is not a price chain; its official public RPC is https://mainnet.base.org.
    rpcUrls: (id) => (id === 8453 ? ['https://mainnet.base.org'] : prices.rpcUrls(id)),
    boardRefreshedAt: async () => (await board.snapshot()).refreshedAt,
  });

  // Public: real pay-per-call (x402) services an agent can pay in USDC, from their manifests.
  app.get('/v1/public/services', async (c) => {
    c.header('Cache-Control', 'public, max-age=600');
    return c.json({ services: await directory.list() });
  });

  // Remote MCP server (Streamable HTTP, stateless, JSON responses). Without a key it offers
  // the public tools (prices, backtests, x402 services); with `Authorization: Bearer <agent
  // key>` also the agent's budget, vault and order tools. Its API calls run in-process
  // against this same app, so they pass the same auth, rules and rate limits as REST calls.
  // It never signs anything: LIVE swaps come back as transactions for the agent's own wallet.
  app.all('/mcp', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    if (c.req.method !== 'POST') {
      return c.json(
        {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Use POST (stateless server)' },
          id: null,
        },
        405,
      );
    }
    const auth = c.req.header('authorization') ?? '';
    const apiKey = /^Bearer\s+(\S{8,200})$/i.exec(auth)?.[1] ?? '';
    const server = createMcpServer({
      baseUrl: 'http://in-process',
      apiKey,
      retries: 0,
      fetchImpl: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
    });
    // No sessionIdGenerator: stateless, a fresh server per request.
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });

  // Public: backtest one strategy (or all of them) on that history.
  app.get('/v1/public/backtest', async (c) => {
    const q = backtestQuerySchema.safeParse(c.req.query());
    if (!q.success)
      throw new HTTPException(400, { message: 'Bad query: symbol, strategy, feeBps' });
    const snap = await series.get(q.data.symbol);
    if (!snap) throw new HTTPException(404, { message: 'No history for this market right now' });
    const pts = snap.points.map((x) => ({ t: x.t, p: Number(x.p) / 1e8 }));
    const params: Record<string, number> = {};
    for (const [k, v] of Object.entries(c.req.query())) {
      if (/^p_[a-z]{1,20}$/.test(k) && /^\d{1,4}$/.test(v)) params[k.slice(2)] = Number(v);
    }
    c.header('Cache-Control', 'public, max-age=300');
    return c.json({
      symbol: snap.symbol,
      refreshedAt: snap.refreshedAt,
      results: q.data.strategy
        ? [runBacktest(pts, q.data.strategy, params, q.data.feeBps)]
        : compareStrategies(pts, q.data.feeBps),
    });
  });
  app.get('/ready', async (c) => {
    await prisma.$queryRaw`SELECT 1`;
    return c.json({ ok: true });
  });

  // --- Agents --------------------------------------------------------------------------
  const agent = new Hono<Env>();
  agent.use('*', requireApiKey(prisma, 'agent'), rateLimit);

  agent.post('/authorize', async (c) => {
    const body = await parseBody(c, authorizeRequestSchema);
    const { projectId, agentId } = c.var.auth;
    const result = await authorizePayment(
      { prisma, logger, ttlSeconds: deps.authorizationTtlSeconds },
      projectId,
      agentId as string,
      body,
    );
    return c.json(result);
  });

  agent.post('/payments/:id/complete', async (c) => {
    const body = await parseBody(c, completeRequestSchema);
    const { projectId, agentId } = c.var.auth;
    try {
      const r = await completePayment(
        prisma,
        projectId,
        agentId as string,
        c.req.param('id'),
        body,
      );
      return c.json({ ok: true, ...r });
    } catch (err) {
      if (err instanceof NotFoundError) throw new HTTPException(404, { message: err.message });
      if (err instanceof ConflictError) throw new HTTPException(409, { message: err.message });
      throw err;
    }
  });

  agent.get('/me', async (c) => {
    const { projectId, agentId } = c.var.auth;
    return c.json(await agentSummary(prisma, projectId, agentId as string, logger));
  });

  // --- Vaults and paper trading -------------------------------------------------------
  const vaultError = (err: unknown): never => {
    if (err instanceof VaultError) throw new HTTPException(err.status, { message: err.message });
    throw err;
  };

  agent.get('/vaults', async (c) => {
    return c.json({ vaults: await listAgentVaults(prisma, c.var.auth.agentId as string) });
  });

  agent.get('/vaults/:id', async (c) => {
    const { projectId, agentId } = c.var.auth;
    const v = await prisma.vault.findFirst({
      where: { id: c.req.param('id'), projectId, agentId: agentId as string },
    });
    if (!v) throw new HTTPException(404, { message: 'Vault not found' });
    const base = {
      id: v.id,
      name: v.name,
      kind: v.kind === 'SPEND' ? 'spend' : 'trade',
      rules: v.rules,
    };
    if (v.kind === 'SPEND') {
      const [one] = await listAgentVaults(prisma, v.agentId).then((xs) =>
        xs.filter((x) => x.id === v.id),
      );
      return c.json({ ...base, phase: one?.phase, sealedUntil: one?.sealedUntil ?? null });
    }
    try {
      const status = await tradeVaultStatus(prisma, prices, v);
      const orders = await prisma.tradeOrder.findMany({
        where: { vaultId: v.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: {
          id: true,
          side: true,
          symbol: true,
          result: true,
          code: true,
          reason: true,
          createdAt: true,
        },
      });
      return c.json({ ...base, ...status, recentOrders: orders });
    } catch (err) {
      return vaultError(err);
    }
  });

  agent.get('/markets', async (c) => {
    const markets = await prisma.market.findMany({
      where: { enabled: true },
      orderBy: [{ kind: 'asc' }, { symbol: 'asc' }],
      select: { symbol: true, name: true, kind: true },
    });
    return c.json({
      markets: markets.map((m) => ({ ...m, kind: m.kind === 'STOCK' ? 'stock' : 'crypto' })),
    });
  });

  agent.get('/markets/:symbol/quote', async (c) => {
    const m = await prisma.market.findUnique({
      where: { symbol: c.req.param('symbol').toUpperCase() },
    });
    if (!m || !m.enabled) throw new HTTPException(404, { message: 'Unknown market' });
    const q = await prices.quote(m);
    if (!q) {
      return c.json(
        { error: { code: 'PRICE_UNAVAILABLE', message: 'Price feed unreachable' } },
        502,
      );
    }
    return c.json({
      symbol: m.symbol,
      priceUsd: microsToDecimal(priceMicros(q.priceE8)),
      priceE8: q.priceE8.toString(),
      updatedAt: q.updatedAt.toISOString(),
      source: 'chainlink',
    });
  });

  const order = async (c: Context<Env>, preview: boolean) => {
    const body = await parseBody(c, orderRequestSchema);
    const { projectId, agentId } = c.var.auth;
    try {
      const r = await placeOrder(prisma, prices, {
        vaultId: c.req.param('id') ?? '',
        projectId,
        actor: 'agent',
        agentId: agentId as string,
        side: body.side,
        symbol: body.symbol,
        ...(body.amountUsd === undefined ? {} : { micros: parseUsd(body.amountUsd) }),
        ...(body.all ? { all: true } : {}),
        ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
        preview,
        live,
      });
      return c.json(r);
    } catch (err) {
      return vaultError(err);
    }
  };
  agent.post('/vaults/:id/orders/preview', (c) => order(c, true));
  agent.post('/vaults/:id/orders', (c) => order(c, false));

  // LIVE: after signing and sending the swap, report its hash; the fill is read on chain.
  agent.post('/vaults/:id/orders/:orderId/confirm', async (c) => {
    const body = await parseBody(c, confirmSchema);
    const { projectId, agentId } = c.var.auth;
    try {
      return c.json(
        await confirmLiveOrder(prisma, prices, live, {
          vaultId: c.req.param('id'),
          orderId: c.req.param('orderId'),
          projectId,
          agentId: agentId as string,
          txHash: body.txHash,
        }),
      );
    } catch (err) {
      return vaultError(err);
    }
  });

  // LIVE: swaps waiting for this agent's signature.
  agent.get('/vaults/:id/orders/pending', async (c) => {
    const { projectId, agentId } = c.var.auth;
    const rows = await prisma.tradeOrder.findMany({
      where: {
        vaultId: c.req.param('id'),
        result: 'PENDING',
        expiresAt: { gt: new Date() },
        vault: { projectId, agentId: agentId as string },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, side: true, symbol: true, live: true, expiresAt: true, createdAt: true },
    });
    return c.json({
      orders: rows.map((o) => {
        const plan = o.live as { transactions?: unknown; wallet?: string } | null;
        return {
          orderId: o.id,
          side: o.side,
          symbol: o.symbol,
          wallet: plan?.wallet ?? null,
          transactions: plan?.transactions ?? [],
          expiresAt: o.expiresAt?.toISOString() ?? null,
          confirmPath: `/v1/agent/vaults/${c.req.param('id')}/orders/${o.id}/confirm`,
        };
      }),
    });
  });
  app.route('/v1/agent', agent);

  // --- Seller middleware events ---------------------------------------------------------
  app.post('/v1/events', requireApiKey(prisma, 'server'), rateLimit, async (c) => {
    const { events } = await parseBody(c, sellerEventBatchSchema);
    const { projectId } = c.var.auth;
    let recorded = 0;
    for (const e of events) {
      const status =
        e.type === 'payment.settled'
          ? 'SETTLED'
          : e.type === 'payment.verified'
            ? 'VERIFIED'
            : 'FAILED';
      const r = await recordInbound(prisma, projectId, {
        externalId: e.paymentId,
        status,
        url: e.resource,
        method: e.method,
        scheme: e.scheme,
        network: e.network,
        asset: e.asset,
        amount: e.amount,
        payTo: e.payTo,
        payer: e.payer,
        transaction: e.transaction,
        facilitatorId: e.facilitatorId,
        latencyMs: e.latencyMs,
        errorReason: e.errorReason,
        occurredAt: new Date(e.occurredAt),
      });
      if (r.changed) recorded++;
      if (e.facilitatorId && e.latencyMs !== undefined && e.type !== 'payment.verified') {
        registry.observe(projectId, {
          facilitatorId: e.facilitatorId,
          operation: 'settle',
          network: e.network,
          ok: e.type === 'payment.settled',
          latencyMs: e.latencyMs,
          occurredAt: e.occurredAt,
        });
      }
    }
    return c.json({ ok: true, received: events.length, recorded });
  });

  // --- Facilitator stats (shared across customers) --------------------------------------
  app.post(
    '/v1/facilitators/observations',
    requireApiKey(prisma, 'server'),
    rateLimit,
    async (c) => {
      const { observations } = await parseBody(
        c,
        z.object({ observations: z.array(facilitatorObservationSchema).min(1).max(500) }),
      );
      for (const o of observations) registry.observe(c.var.auth.projectId, o);
      return c.json({ ok: true, received: observations.length });
    },
  );
  app.get('/v1/facilitators/stats', requireApiKey(prisma, 'server'), rateLimit, async (c) => {
    return c.json({ windowSeconds: 3600, facilitators: await registry.stats() });
  });

  // --- Hosted facilitator (x402 facilitator HTTP API) -----------------------------------
  const fac = new Hono<Env>();
  fac.use('*', requireApiKey(prisma, 'server'), rateLimit);

  fac.get('/supported', async (c) => {
    const router = await registry.forProject(c.var.auth.projectId);
    try {
      return c.json(await router.getSupported());
    } catch (err) {
      logger.warn({ err }, 'hosted getSupported failed');
      return c.json(
        { error: { code: 'FACILITATOR_UNAVAILABLE', message: 'No facilitator reachable' } },
        502,
      );
    }
  });

  fac.post('/verify', async (c) => {
    const body = await parseBody(c, facilitatorBody);
    const payload = body.paymentPayload as PaymentPayload;
    const reqs = body.paymentRequirements as PaymentRequirements;
    const { projectId } = c.var.auth;
    const router = await registry.forProject(projectId);
    const started = Date.now();
    const base = inboundBase(payload, reqs);
    try {
      const result = await router.verify(payload, reqs);
      await recordInbound(prisma, projectId, {
        ...base,
        status: result.isValid ? 'VERIFIED' : 'FAILED',
        payer: result.payer,
        facilitatorId: router.facilitatorFor(payload),
        latencyMs: Date.now() - started,
        errorReason: result.isValid ? undefined : (result.invalidReason ?? 'invalid'),
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof VerifyError) {
        await recordInbound(prisma, projectId, {
          ...base,
          status: 'FAILED',
          payer: err.payer,
          errorReason: err.invalidReason ?? err.message,
        });
        return c.json(
          {
            isValid: false,
            invalidReason: err.invalidReason,
            invalidMessage: err.invalidMessage,
            payer: err.payer,
          },
          400,
        );
      }
      logger.warn({ err, projectId }, 'hosted verify failed');
      return c.json(
        { error: { code: 'FACILITATOR_UNAVAILABLE', message: 'Verification unavailable' } },
        502,
      );
    }
  });

  fac.post('/settle', async (c) => {
    const body = await parseBody(c, facilitatorBody);
    const payload = body.paymentPayload as PaymentPayload;
    const reqs = body.paymentRequirements as PaymentRequirements;
    const { projectId } = c.var.auth;
    const router = await registry.forProject(projectId);
    const started = Date.now();
    const base = inboundBase(payload, reqs);
    try {
      const result = await router.settle(payload, reqs);
      await recordInbound(prisma, projectId, {
        ...base,
        status: result.success ? 'SETTLED' : 'FAILED',
        payer: result.payer,
        transaction: result.transaction || undefined,
        facilitatorId: router.facilitatorFor(payload),
        latencyMs: Date.now() - started,
        errorReason: result.success ? undefined : (result.errorReason ?? 'settle failed'),
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof SettleError) {
        await recordInbound(prisma, projectId, {
          ...base,
          status: 'FAILED',
          payer: err.payer,
          transaction: err.transaction || undefined,
          errorReason: err.errorReason ?? err.message,
        });
        return c.json(
          {
            success: false,
            errorReason: err.errorReason,
            errorMessage: err.errorMessage,
            payer: err.payer,
            transaction: err.transaction,
            network: reqs.network,
          },
          400,
        );
      }
      // Timeouts and transport errors: the payment may or may not have settled. Leave it
      // VERIFIED and let the seller's x402 server treat this as a failed settlement.
      logger.error({ err, projectId }, 'hosted settle outcome unknown');
      return c.json(
        { error: { code: 'SETTLEMENT_UNKNOWN', message: 'Settlement outcome unknown' } },
        502,
      );
    }
  });
  app.route('/facilitator', fac);

  return app;
}

function inboundBase(payload: PaymentPayload, reqs: PaymentRequirements) {
  return {
    externalId: paymentKey(payload),
    url: payload.resource?.url ?? 'unknown://',
    scheme: reqs.scheme,
    network: reqs.network,
    asset: reqs.asset,
    amount: reqs.amount,
    payTo: reqs.payTo,
  };
}
