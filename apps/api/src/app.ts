import { randomUUID } from 'node:crypto';
import {
  apiKeyKind,
  authorizeRequestSchema,
  completeRequestSchema,
  facilitatorObservationSchema,
  hashApiKey,
  looksLikeApiKey,
  sellerEventBatchSchema,
  validateOutboundUrl,
} from '@aetherpay/core';
import {
  endpointPoster,
  guaranteeViews,
  listGuarantees,
  normalizeEndpointUrl,
  type BondedChain,
  type PrismaClient,
  type SkillEngine,
} from '@aetherpay/db';
import { createServer as createMcpServer, createSkillsServer } from '@aetherpay/mcp';
import { paymentKey } from '@aetherpay/router';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { PaymentPayloadSchema, PaymentRequirementsSchema } from '@x402/core/schemas';
import {
  SettleError,
  VerifyError,
  type PaymentPayload,
  type PaymentRequirements,
} from '@x402/core/types';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { ServiceDirectory } from './services/directory.js';
import { registerGuaranteeRoutes } from './services/guarantees.js';
import { registerPublicRoutes } from './services/public.js';
import { registerOAuthRoutes, resourceMetadataUrl, SKILLS_MCP_PATH } from './services/oauth.js';
import { registerSkillRoutes } from './services/skills.js';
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
  /** Public URLs (links in agent registration files). Defaults: the production hosts. */
  publicApiUrl?: string;
  dashboardUrl?: string;
  /** Directory of payable x402 services. Default: the curated list in services/directory. */
  directory?: ServiceDirectory;
  /** Guarantee contracts on Base (null or absent: guarantee reads work, writes answer 503). */
  bondedChain?: BondedChain | null;
  /** Runs marketplace skills (seller endpoints, and the AI model for instruction skills). */
  skillEngine?: SkillEngine;
  /** Fetches OAuth client metadata documents (default: https fetch, public hosts only). */
  fetchClientMetadata?: (url: string) => Promise<unknown>;
  now?: () => Date;
}

type Env = { Variables: AppVariables };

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
  const directory = deps.directory ?? new ServiceDirectory({ prisma });
  const dashboardUrl = (deps.dashboardUrl ?? 'https://privex.world').replace(/\/+$/, '');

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

  // Public: metrics, agent leaderboard and profiles (ERC-8004 files), status.
  registerPublicRoutes(app, {
    prisma,
    ...(deps.publicApiUrl ? { apiUrl: deps.publicApiUrl } : {}),
    ...(deps.dashboardUrl ? { dashboardUrl: deps.dashboardUrl } : {}),
    // Official public RPCs (https://docs.base.org/base-chain/network-information).
    rpcUrls: (id) =>
      id === 8453 ? ['https://mainnet.base.org'] : id === 84532 ? ['https://sepolia.base.org'] : [],
  });

  // Public: real pay-per-call (x402) services an agent can pay in USDC, from their manifests,
  // with the bond behind each one as our records show it (never as the manifest claims it).
  app.get('/v1/public/services', async (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    const [services, rows] = await Promise.all([directory.list(), listGuarantees(prisma)]);
    const views = await guaranteeViews(prisma, rows, { siteUrl: dashboardUrl });
    const byUrl = new Map(views.map((v) => [v.endpointUrl, v]));
    const norm = (u: string) => {
      try {
        return normalizeEndpointUrl(u);
      } catch {
        return u;
      }
    };
    return c.json({
      services: services.map((s) => {
        const g = s.endpoints.map((e) => byUrl.get(norm(e.url))).find((v) => v !== undefined);
        return {
          ...s,
          guarantee: g
            ? {
                id: g.id,
                bonded: g.bonded,
                bondUsd: g.bondUsd,
                uptimePct: g.terms.uptimePct,
                p95LatencyMs: g.terms.p95LatencyMs,
                payoutMultiple: g.terms.payoutMultiple,
                reliabilityUrl: g.reliabilityUrl,
              }
            : null,
        };
      }),
    });
  });

  registerGuaranteeRoutes(app, {
    prisma,
    chain: deps.bondedChain ?? null,
    siteUrl: dashboardUrl,
    parseBody,
    rateLimit,
    ...(deps.now ? { now: deps.now } : {}),
  });

  // Skills marketplace: public listings, and runs for connected apps.
  registerSkillRoutes(app, {
    prisma,
    engine: deps.skillEngine ?? {
      model: null,
      post: endpointPoster({ allowPrivate: false }),
      encryptionKey: Buffer.alloc(32),
    },
    siteUrl: dashboardUrl,
    rateLimit,
    parseBody,
    ...(deps.now ? { now: deps.now } : {}),
  });

  // OAuth for the skills connector (Claude, other MCP clients, the browser extension).
  const apiUrl = (deps.publicApiUrl ?? 'https://api.privex.world').replace(/\/+$/, '');
  registerOAuthRoutes(app, {
    prisma,
    apiUrl,
    dashboardUrl,
    fetchJson: deps.fetchClientMetadata ?? fetchMetadataDocument,
    ...(deps.now ? { now: deps.now } : {}),
  });

  // The skills connector: one MCP endpoint with the whole marketplace. Needs the
  // connection's key; without one it answers 401 with the OAuth discovery link, which is
  // how Claude and other MCP clients start the sign-in.
  app.all(SKILLS_MCP_PATH, bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const unauthorized = (message: string) => {
      c.header(
        'WWW-Authenticate',
        `Bearer resource_metadata="${resourceMetadataUrl(apiUrl)}", scope="skills"`,
      );
      return c.json({ error: { code: 'UNAUTHORIZED', message } }, 401);
    };
    const key = /^Bearer\s+(\S{8,200})$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
    if (!key || !looksLikeApiKey(key) || apiKeyKind(key) !== 'agent')
      return unauthorized('Connect your account to use the skills marketplace');
    const row = await prisma.apiKey.findUnique({
      where: { hash: hashApiKey(key) },
      select: { revokedAt: true, agentId: true },
    });
    if (!row || row.revokedAt || !row.agentId) return unauthorized('Invalid or revoked key');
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
    const server = createSkillsServer({
      baseUrl: 'http://in-process',
      apiKey: key,
      retries: 0,
      timeoutMs: 120_000,
      fetchImpl: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });

  // Remote MCP server (Streamable HTTP, stateless, JSON responses). Without a key it offers
  // the public tools (x402 services, guarantee lookups, reliability, claims); with
  // `Authorization: Bearer <agent key>` also the agent's budget and vault tools. Its API calls
  // run in-process against this same app, so they pass the same auth, rules and rate limits
  // as REST calls. It never signs anything.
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

  // --- Spend vaults (sealed limits) ---------------------------------------------------
  agent.get('/vaults', async (c) => {
    return c.json({ vaults: await listAgentVaults(prisma, c.var.auth.agentId as string) });
  });

  agent.get('/vaults/:id', async (c) => {
    const { projectId, agentId } = c.var.auth;
    const v = await prisma.vault.findFirst({
      where: { id: c.req.param('id'), projectId, agentId: agentId as string },
    });
    if (!v) throw new HTTPException(404, { message: 'Vault not found' });
    const [one] = await listAgentVaults(prisma, v.agentId).then((xs) =>
      xs.filter((x) => x.id === v.id),
    );
    return c.json({
      id: v.id,
      name: v.name,
      kind: 'spend',
      rules: v.rules,
      phase: one?.phase,
      sealedUntil: one?.sealedUntil ?? null,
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

/** Client ID Metadata Documents: https only, public hosts, no redirects, at most 64 KB. */
async function fetchMetadataDocument(url: string): Promise<unknown> {
  validateOutboundUrl(url, false);
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new Error('metadata document too large');
  return JSON.parse(text) as unknown;
}
