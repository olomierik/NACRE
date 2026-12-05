import { microsToUsd, parseUsdToMicros } from '@nacre/shared';
import { checkAddress, type PearlNetwork } from '@nacre/wallet-core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ensureUserAndAccount } from '../../auth/accounts.js';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import { audit } from '../../lib/audit.js';
import { encryptSecret, last4, platformKeyContext } from '../../lib/crypto/envelope.js';
import type { Db } from '../../lib/db.js';
import type { Notifier } from '../../lib/notify.js';
import { AppError } from '../../lib/errors.js';
import type { RedisClient } from '../../lib/redis.js';
import type { AgentHub } from '../agents/hub.js';
import { agentBaseUrl, newAgentToken } from '../agents/protocol.js';
import { apiBaseUrl, installCommand } from '../agents/routes.js';
import { refundOnDelist } from '../marketplace/fee-service.js';
import { minerEarnings } from './earnings.js';
import { MinerNetError, parseEndpointUrl } from './net.js';
import { loadEndpoint, newEndpointKey, onboardEndpoint, type EndpointRow } from './service.js';

export interface MinerRouteDeps {
  db: Db;
  redis: RedisClient;
  guards: AuthGuards;
  masterKey: Buffer;
  network: PearlNetwork;
  allowPrivate: boolean;
  agents?: AgentHub | null;
  /** API_PUBLIC_URL, for the agent install command. */
  publicUrl?: string | undefined;
  /** Emails the owner when the payout address changes (ARCHITECTURE security). */
  notifier?: Notifier;
  /** PAYOUT_ADDRESS_HOLD_HOURS, quoted in that email. */
  holdHours?: number;
  /** MINER_NETWORK_FEE_BPS + MARKETPLACE_COMMISSION_BPS: what owners keep of their price. */
  marketplaceFeeBps?: number;
}

const MAX_ENDPOINTS_PER_MINER = 20;
const ONBOARD_COOLDOWN_S = 30;

const displayName = z.string().trim().min(2, 'Use at least 2 characters').max(60);
const payoutAddress = z.string().trim().max(120).nullable();
const createMinerBody = z.object({ displayName, payoutAddress: payoutAddress.optional() }).strict();
const updateMinerBody = z
  .object({ displayName: displayName.optional(), payoutAddress: payoutAddress.optional() })
  .strict();
const createEndpointBody = z.union([
  z
    .object({
      connection: z.literal('https').optional(),
      url: z.string().trim().min(1).max(500),
      modelSlug: z.string().min(1).max(200),
    })
    .strict(),
  z.object({ connection: z.literal('agent'), modelSlug: z.string().min(1).max(200) }).strict(),
]);
const idParams = z.object({ id: z.uuid() });

/** Miners are paid out, so their sessions must have passed 2FA (ARCHITECTURE.md). */
export function requireMinerMfa(req: FastifyRequest): Promise<void> {
  if (authOf(req).aal !== 'aal2') {
    throw new AppError(
      403,
      'permission_error',
      'Turn on two-factor authentication and sign in with it to run a miner.',
      { code: 'miner_mfa_required' },
    );
  }
  return Promise.resolve();
}

/** The vLLM command a miner runs, following Pearl's README (miner/vllm-miner/README.md). */
function launchCommand(model: string, key: string): string {
  return [
    'docker run --rm -it --gpus all -p 8000:8000 \\',
    '  -e PEARLD_RPC_URL=<your pearld RPC URL> -e HF_TOKEN=<your Hugging Face token> \\',
    '  -v ~/.cache/huggingface:/root/.cache/huggingface --shm-size 8g \\',
    `  vllm_miner:latest ${model} \\`,
    `  --host 0.0.0.0 --port 8000 --api-key ${key}`,
  ].join('\n');
}

const gpuSchema = z.array(
  z.object({ name: z.string(), memoryMiB: z.number(), computeCap: z.string() }).loose(),
);

/** What the console shows about an agent: never the token, only its prefix. */
function agentView(ep: EndpointRow, connected: boolean) {
  if (ep.connection !== 'agent') return null;
  const info = (ep.agentInfo ?? {}) as Record<string, unknown>;
  const gpus = gpuSchema.safeParse(info.gpus);
  const node = z
    .object({ height: z.number(), headers: z.number(), synced: z.boolean(), peers: z.number() })
    .nullable()
    .safeParse(info.node ?? null);
  return {
    connected,
    tokenPrefix: ep.agentTokenPrefix,
    version: typeof info.version === 'string' ? info.version : null,
    gpus: gpus.success
      ? gpus.data.map((g) => ({ name: g.name, memoryMiB: g.memoryMiB, computeCap: g.computeCap }))
      : [],
    vllmHealthy: info.vllmHealthy === true,
    node: node.success ? node.data : null,
    pool: info.pool === true,
    connectedAt: ep.agentConnectedAt,
    lastSeenAt: ep.agentSeenAt,
  };
}

/** Per-1M-token USD price, e.g. "0.28". Up to 6 decimals (micro-dollars). */
const usdPrice = z.string().trim().max(20);
const listingBody = z.object({ priceIn: usdPrice, priceOut: usdPrice }).strict();

function listingView(ep: EndpointRow, feeBps: number) {
  const l = ep.listing;
  if (!l) return null;
  const keep = (p: bigint) => microsToUsd(p - (p * BigInt(feeBps)) / 10_000n);
  return {
    id: l.id,
    status: l.status,
    priceIn: microsToUsd(l.priceInMicrosPer1M),
    priceOut: microsToUsd(l.priceOutMicrosPer1M),
    /** What the owner earns per 1M tokens after the network fee and commission. */
    earnIn: keep(l.priceInMicrosPer1M),
    earnOut: keep(l.priceOutMicrosPer1M),
    listedAt: l.createdAt,
    delistedAt: l.delistedAt,
    /** Listing fee (M19): the listing routes until then while the fee is on. */
    paidThrough: l.paidThrough,
  };
}

function publicEndpoint(ep: EndpointRow, connected = false, feeBps = 2_000) {
  const route = ep.routes[0];
  return {
    listing: listingView(ep, feeBps),
    id: ep.id,
    name: ep.name,
    connection: ep.connection,
    url: ep.connection === 'agent' ? null : ep.baseUrl.replace(/\/v1$/, ''),
    agent: agentView(ep, connected),
    model: route
      ? {
          slug: route.model.slug,
          servedAs: route.upstreamModelName,
          // The marketplace price may not exceed these (USD per 1M tokens).
          listPriceIn: microsToUsd(route.model.inputPriceMicrosPer1M),
          listPriceOut: microsToUsd(route.model.outputPriceMicrosPer1M),
        }
      : null,
    status: ep.status,
    onboarded: ep.onboardedAt !== null,
    onboardedAt: ep.onboardedAt,
    trustScore: ep.trustScore,
    keyLast4: ep.platformKeyLast4,
    health: { consecutiveFailures: ep.healthFailures, lastCheckedAt: ep.lastHealthAt },
    lastSpotCheckAt: ep.lastSpotCheckAt,
    createdAt: ep.createdAt,
  };
}

export function minerRoutes(app: FastifyInstance, deps: MinerRouteDeps): void {
  const { db } = deps;
  const read = [deps.guards.requireUser, deps.guards.requireMfa];
  const write = [deps.guards.requireUser, requireMinerMfa];
  const feeBps = deps.marketplaceFeeBps ?? 2_000;

  function validPayout(address: string | null | undefined): string | null | undefined {
    if (address === undefined || address === null || address === '')
      return address === '' ? null : address;
    const c = checkAddress(address, deps.network);
    if (!c.ok) {
      throw new AppError(400, 'invalid_request_error', `Invalid payout address: ${c.message}`, {
        param: 'payoutAddress',
        code: 'invalid_address',
      });
    }
    return c.address;
  }

  async function minerOf(req: FastifyRequest) {
    return db.miner.findUnique({ where: { userId: authOf(req).userId } });
  }

  async function activeMinerOf(req: FastifyRequest) {
    const miner = await minerOf(req);
    if (!miner) {
      throw new AppError(404, 'not_found_error', 'Register as a miner first.', {
        code: 'not_a_miner',
      });
    }
    if (miner.status !== 'active') {
      throw new AppError(403, 'permission_error', 'This miner account is suspended.', {
        code: 'miner_suspended',
      });
    }
    return miner;
  }

  async function ownEndpoint(req: FastifyRequest, minerId: string): Promise<EndpointRow> {
    const { id } = idParams.parse(req.params);
    const ep = await loadEndpoint(db, id);
    if (!ep || ep.minerId !== minerId) {
      throw new AppError(404, 'not_found_error', 'Endpoint not found.', {
        code: 'endpoint_not_found',
      });
    }
    return ep;
  }

  app.get('/api/miner', { preHandler: read }, async (req) => {
    const miner = await minerOf(req);
    if (!miner) return { miner: null, endpoints: [] };
    const endpoints = await db.provider.findMany({
      where: { minerId: miner.id, kind: 'miner' },
      include: { routes: { include: { model: true } }, listing: true },
      orderBy: { createdAt: 'asc' },
    });
    return {
      miner: {
        id: miner.id,
        displayName: miner.displayName,
        payoutAddress: miner.payoutAddress,
        payoutAsset: miner.payoutAsset,
        status: miner.status,
        createdAt: miner.createdAt,
      },
      endpoints: await Promise.all(
        endpoints.map(async (ep) =>
          publicEndpoint(
            ep,
            ep.connection === 'agent' && deps.agents ? await deps.agents.isConnected(ep.id) : false,
            feeBps,
          ),
        ),
      ),
    };
  });

  app.get('/api/miner/earnings', { preHandler: read }, async (req) => {
    const miner = await minerOf(req);
    if (!miner) {
      throw new AppError(404, 'not_found_error', 'Register as a miner first.', {
        code: 'not_a_miner',
      });
    }
    return { data: await minerEarnings(db, miner.id) };
  });

  /** Models miners may serve, with the exact id their vLLM server must report. */
  app.get('/api/miner/models', { preHandler: read }, async () => {
    const models = await db.model.findMany({
      where: { active: true, minerModelName: { not: null } },
      orderBy: { slug: 'asc' },
    });
    return {
      data: models.map((m) => ({
        slug: m.slug,
        displayName: m.displayName,
        servedAs: m.minerModelName,
        contextLength: m.contextLength,
      })),
    };
  });

  app.post('/api/miner', { preHandler: write }, async (req, reply) => {
    const body = createMinerBody.parse(req.body);
    const auth = authOf(req);
    await ensureUserAndAccount(db, auth);
    if (await minerOf(req)) {
      throw new AppError(409, 'invalid_request_error', 'You are already registered as a miner.', {
        code: 'already_miner',
      });
    }
    const address = validPayout(body.payoutAddress) ?? null;
    const miner = await db.miner.create({
      data: {
        userId: auth.userId,
        displayName: body.displayName,
        payoutAddress: address,
        payoutAddressChangedAt: address ? new Date() : null,
      },
    });
    await audit(db, req, {
      action: 'miner.registered',
      target: miner.id,
      meta: { payoutAddress: address },
    });
    return reply.status(201).send({
      miner: {
        id: miner.id,
        displayName: miner.displayName,
        payoutAddress: address,
        status: miner.status,
      },
    });
  });

  app.patch('/api/miner', { preHandler: write }, async (req) => {
    const body = updateMinerBody.parse(req.body);
    const miner = await activeMinerOf(req);
    const address = validPayout(body.payoutAddress);
    const changed = address !== undefined && address !== miner.payoutAddress;
    const changedAt = new Date();
    const updated = await db.miner.update({
      where: { id: miner.id },
      data: {
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(changed
          ? // A new address starts the payout hold (PAYOUT_ADDRESS_HOLD_HOURS).
            { payoutAddress: address, payoutAddressChangedAt: address ? changedAt : null }
          : {}),
      },
    });
    if (changed) {
      // Payout address changes are always audited, and the owner is told by email so a
      // change they didn't make is noticed within the hold.
      await audit(db, req, {
        action: 'miner.payout_address_changed',
        target: miner.id,
        meta: { from: miner.payoutAddress, to: address },
      });
      const holdHours = deps.holdHours ?? 48;
      void deps.notifier
        ?.payoutAddressChanged({
          email: authOf(req).email,
          minerId: miner.id,
          displayName: updated.displayName,
          from: miner.payoutAddress,
          to: address,
          changedAt,
          holdUntil: address ? new Date(changedAt.getTime() + holdHours * 3_600_000) : null,
        })
        .catch((e: unknown) => {
          req.log.error({ err: e instanceof Error ? e.message : 'unknown' }, 'notify failed');
        });
    }
    return {
      miner: {
        id: updated.id,
        displayName: updated.displayName,
        payoutAddress: updated.payoutAddress,
        status: updated.status,
      },
    };
  });

  app.post('/api/miner/endpoints', { preHandler: write }, async (req, reply) => {
    const body = createEndpointBody.parse(req.body);
    const miner = await activeMinerOf(req);
    const viaAgent = body.connection === 'agent';
    let baseUrl: string | null = null;
    if (!viaAgent) {
      try {
        baseUrl = parseEndpointUrl(body.url, { allowPrivate: deps.allowPrivate }).baseUrl;
      } catch (e) {
        if (e instanceof MinerNetError) {
          throw new AppError(400, 'invalid_request_error', e.message, {
            param: 'url',
            code: 'invalid_url',
          });
        }
        throw e;
      }
    }
    const model = await db.model.findUnique({ where: { slug: body.modelSlug } });
    if (!model?.active || !model.minerModelName) {
      throw new AppError(400, 'invalid_request_error', 'Miners cannot serve this model.', {
        param: 'modelSlug',
        code: 'model_not_minable',
      });
    }
    const count = await db.provider.count({ where: { minerId: miner.id } });
    if (count >= MAX_ENDPOINTS_PER_MINER) {
      throw new AppError(
        400,
        'invalid_request_error',
        `At most ${String(MAX_ENDPOINTS_PER_MINER)} endpoints per miner.`,
        {
          code: 'too_many_endpoints',
        },
      );
    }

    // Agent endpoints also get an endpoint key, so routing treats every miner alike, but it is
    // never shown or sent anywhere: the agent uses its own local vLLM key (agents/transport.ts).
    const key = newEndpointKey();
    const agentToken = viaAgent ? newAgentToken() : null;
    const minerModelName = model.minerModelName;
    const ep = await db.$transaction(async (tx) => {
      const created = await tx.provider.create({
        data: {
          slug: `miner-${miner.id.slice(-8)}-${String(Date.now()).slice(-6)}`,
          name: `${miner.displayName} #${String(count + 1)}`,
          adapter: 'openai_compat',
          kind: 'miner',
          baseUrl: baseUrl ?? 'agent://pending/v1',
          connection: viaAgent ? 'agent' : 'https',
          ...(agentToken
            ? { agentTokenHash: agentToken.hash, agentTokenPrefix: agentToken.prefix }
            : {}),
          // Not routed until onboarding passes; M11 adds miners to routing under share caps.
          status: 'paused',
          resaleAllowed: false,
          trustScore: 0,
          minerId: miner.id,
        },
      });
      const enc = encryptSecret(key, deps.masterKey, platformKeyContext(created.id));
      await tx.provider.update({
        where: { id: created.id },
        data: {
          ...(viaAgent ? { baseUrl: agentBaseUrl(created.id) } : {}),
          platformKeyCiphertext: new Uint8Array(enc.ciphertext),
          platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
          platformKeyLast4: last4(key),
        },
      });
      // The declaration: this endpoint serves exactly this model. The route is active from the
      // start: the provider's status and onboardedAt gate routing (catalog.ts), and the price the
      // miner earns comes from the model's price, not this route's cost (metering.ts).
      await tx.providerModel.create({
        data: {
          providerId: created.id,
          modelId: model.id,
          upstreamModelName: minerModelName,
          costInMicrosPer1M: 0n,
          costOutMicrosPer1M: 0n,
          active: true,
        },
      });
      return created;
    });
    await audit(db, req, {
      action: 'miner.endpoint_added',
      target: ep.id,
      meta: { model: model.slug, connection: viaAgent ? 'agent' : 'https' },
    });
    const row = await loadEndpoint(db, ep.id);
    if (agentToken) {
      // The token is returned once and never again (CLAUDE.md rule 7).
      return reply.status(201).send({
        endpoint: row ? publicEndpoint(row, false, feeBps) : null,
        agentToken: agentToken.token,
        command: installCommand(apiBaseUrl(req, deps.publicUrl), agentToken.token),
      });
    }
    // The key is returned once and never again (CLAUDE.md rule 7 spirit, as for API keys).
    return reply.status(201).send({
      endpoint: row ? publicEndpoint(row, false, feeBps) : null,
      apiKey: key,
      command: launchCommand(minerModelName, key),
    });
  });

  /** New agent token: the old one stops working at once; a connected agent using it is dropped within a minute. */
  app.post('/api/miner/endpoints/:id/rotate-agent-token', { preHandler: write }, async (req) => {
    const miner = await activeMinerOf(req);
    const ep = await ownEndpoint(req, miner.id);
    if (ep.connection !== 'agent') {
      throw new AppError(400, 'invalid_request_error', 'This endpoint does not use the agent.', {
        code: 'not_an_agent_endpoint',
      });
    }
    if (ep.status === 'suspended') {
      throw new AppError(403, 'permission_error', 'This endpoint is suspended.', {
        code: 'endpoint_suspended',
      });
    }
    const token = newAgentToken();
    await db.provider.update({
      where: { id: ep.id },
      data: { agentTokenHash: token.hash, agentTokenPrefix: token.prefix },
    });
    await audit(db, req, { action: 'miner.agent_token_rotated', target: ep.id });
    return {
      agentToken: token.token,
      command: installCommand(apiBaseUrl(req, deps.publicUrl), token.token),
    };
  });

  app.post('/api/miner/endpoints/:id/rotate-key', { preHandler: write }, async (req) => {
    const miner = await activeMinerOf(req);
    const ep = await ownEndpoint(req, miner.id);
    if (ep.connection === 'agent') {
      throw new AppError(400, 'invalid_request_error', 'Agent endpoints use an agent token.', {
        code: 'agent_endpoint',
      });
    }
    if (ep.status === 'suspended') {
      throw new AppError(403, 'permission_error', 'This endpoint is suspended.', {
        code: 'endpoint_suspended',
      });
    }
    const key = newEndpointKey();
    const enc = encryptSecret(key, deps.masterKey, platformKeyContext(ep.id));
    await db.provider.update({
      where: { id: ep.id },
      data: {
        platformKeyCiphertext: new Uint8Array(enc.ciphertext),
        platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
        platformKeyLast4: last4(key),
        // The miner must restart vLLM with the new key, then onboard again.
        status: 'paused',
        onboardedAt: null,
        healthFailures: 0,
      },
    });
    await audit(db, req, { action: 'miner.endpoint_key_rotated', target: ep.id });
    return {
      apiKey: key,
      command: launchCommand(ep.routes[0]?.upstreamModelName ?? '<model>', key),
    };
  });

  app.post('/api/miner/endpoints/:id/onboard', { preHandler: write }, async (req) => {
    const miner = await activeMinerOf(req);
    const ep = await ownEndpoint(req, miner.id);
    if (ep.status === 'suspended') {
      throw new AppError(403, 'permission_error', 'This endpoint is suspended. Contact support.', {
        code: 'endpoint_suspended',
      });
    }
    const lock = await deps.redis.set(
      `miner-onboard:${ep.id}`,
      '1',
      'EX',
      ONBOARD_COOLDOWN_S,
      'NX',
    );
    if (lock !== 'OK') {
      throw new AppError(
        429,
        'rate_limit_error',
        `Wait ${String(ONBOARD_COOLDOWN_S)} seconds between checks.`,
        {
          code: 'onboarding_cooldown',
        },
      );
    }
    const result = await onboardEndpoint(
      {
        db,
        masterKey: deps.masterKey,
        allowPrivate: deps.allowPrivate,
        log: req.log,
        agents: deps.agents ?? null,
      },
      ep,
    );
    const row = await loadEndpoint(db, ep.id);
    return {
      passed: result.passed,
      steps: result.steps,
      endpoint: row ? publicEndpoint(row, false, feeBps) : null,
    };
  });

  app.get('/api/miner/endpoints/:id/checks', { preHandler: read }, async (req) => {
    const miner = await minerOf(req);
    if (!miner)
      throw new AppError(404, 'not_found_error', 'Register as a miner first.', {
        code: 'not_a_miner',
      });
    const ep = await ownEndpoint(req, miner.id);
    const checks = await db.minerCheck.findMany({
      where: { providerId: ep.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return {
      data: checks.map((c) => ({
        id: c.id,
        kind: c.kind,
        passed: c.passed,
        detail: c.detail,
        latencyMs: c.latencyMs,
        createdAt: c.createdAt,
      })),
    };
  });

  app.delete('/api/miner/endpoints/:id', { preHandler: write }, async (req) => {
    const miner = await activeMinerOf(req);
    const ep = await ownEndpoint(req, miner.id);
    if (ep.status === 'suspended') {
      throw new AppError(403, 'permission_error', 'Suspended endpoints are kept for review.', {
        code: 'endpoint_suspended',
      });
    }
    if (await db.usageEvent.findFirst({ where: { providerId: ep.id }, select: { id: true } })) {
      throw new AppError(
        409,
        'invalid_request_error',
        'This endpoint has served traffic and is kept for records.',
        {
          code: 'endpoint_has_history',
        },
      );
    }
    await db.$transaction([
      db.listing.deleteMany({ where: { providerId: ep.id } }),
      db.providerModel.deleteMany({ where: { providerId: ep.id } }),
      db.provider.delete({ where: { id: ep.id } }),
    ]);
    await audit(db, req, { action: 'miner.endpoint_removed', target: ep.id });
    return { deleted: true };
  });

  /**
   * List an endpoint on the GPU marketplace at the owner's price, or change the price
   * (M18). Miner endpoints get traffic only while listed. The price may not exceed the
   * model's list price, so developers never pay more than the catalogue says.
   */
  app.put('/api/miner/endpoints/:id/listing', { preHandler: write }, async (req) => {
    const miner = await activeMinerOf(req);
    const ep = await ownEndpoint(req, miner.id);
    const body = listingBody.parse(req.body);
    if (ep.status === 'suspended') {
      throw new AppError(403, 'permission_error', 'Suspended endpoints cannot be listed.', {
        code: 'endpoint_suspended',
      });
    }
    const route = ep.routes[0];
    if (!route) {
      throw new AppError(409, 'invalid_request_error', 'This endpoint has no model yet.', {
        code: 'endpoint_without_model',
      });
    }
    const prices = { in: parseUsdToMicros(body.priceIn), out: parseUsdToMicros(body.priceOut) };
    for (const [side, value, max] of [
      ['priceIn', prices.in, route.model.inputPriceMicrosPer1M],
      ['priceOut', prices.out, route.model.outputPriceMicrosPer1M],
    ] as const) {
      if (value === null) {
        throw new AppError(
          400,
          'invalid_request_error',
          'Enter a price in US dollars, like 0.25.',
          {
            param: side,
            code: 'invalid_price',
          },
        );
      }
      if (value > max) {
        throw new AppError(
          400,
          'invalid_request_error',
          `The price can't be above the model's list price ($${microsToUsd(max)} per 1M tokens).`,
          { param: side, code: 'price_above_list' },
        );
      }
    }
    const priceIn = prices.in ?? 0n;
    const priceOut = prices.out ?? 0n;
    const before = ep.listing;
    const listing = await db.listing.upsert({
      where: { providerId: ep.id },
      create: {
        providerId: ep.id,
        minerId: miner.id,
        priceInMicrosPer1M: priceIn,
        priceOutMicrosPer1M: priceOut,
      },
      update: {
        priceInMicrosPer1M: priceIn,
        priceOutMicrosPer1M: priceOut,
        status: 'listed',
        delistedAt: null,
      },
    });
    await audit(db, req, {
      action: before ? 'listing.updated' : 'listing.created',
      target: listing.id,
      meta: {
        providerId: ep.id,
        priceIn: priceIn.toString(),
        priceOut: priceOut.toString(),
        ...(before
          ? {
              from: {
                priceIn: before.priceInMicrosPer1M.toString(),
                priceOut: before.priceOutMicrosPer1M.toString(),
                status: before.status,
              },
            }
          : {}),
      },
    });
    const fresh = await loadEndpoint(db, ep.id);
    return { listing: fresh ? listingView(fresh, feeBps) : null };
  });

  /** Take an endpoint off the marketplace: it stops getting traffic within ~15 s. */
  app.delete('/api/miner/endpoints/:id/listing', { preHandler: write }, async (req) => {
    const miner = await activeMinerOf(req);
    const ep = await ownEndpoint(req, miner.id);
    if (ep.listing?.status !== 'listed') {
      throw new AppError(404, 'not_found_error', 'This endpoint is not listed.', {
        code: 'listing_not_found',
      });
    }
    const listingId = ep.listing.id;
    const now = new Date();
    // Delisting early refunds the unused part of any paid listing-fee period (M19).
    const refunds = await db.$transaction(async (tx) => {
      await tx.listing.update({
        where: { id: listingId },
        data: { status: 'delisted', delistedAt: now },
      });
      return refundOnDelist(tx, listingId, now);
    });
    await audit(db, req, {
      action: 'listing.delisted',
      target: listingId,
      meta: { providerId: ep.id, refunds },
    });
    return { delisted: true, refunds };
  });
}
