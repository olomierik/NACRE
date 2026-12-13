/**
 * Bonded guarantees over HTTP:
 *
 * Public (no key): GET /v1/guarantees, /v1/guarantees/:id, /v1/guarantees/:id/reliability,
 * GET /v1/payouts/:buyer, POST /v1/payouts/:buyer/claim, POST /v1/receipts (buyer SDKs).
 * Provider (server key): POST /v1/disputes, POST /v1/guarantees/:id/maintenance,
 * POST /v1/guarantees/:id/link.
 * Monitors (signed requests): targets, probe reports, epoch inputs, root signatures.
 */
import {
  DISPUTE_FEE_MICROS,
  epochOf,
  MONITOR_AUTH_SKEW_SECONDS,
  monitorAuthMessage,
  probeBatchSchema,
  receiptBatchSchema,
  termsAt,
  validateMaintenance,
  type RootToSign,
} from '@aetherpay/core';
import { disputeCourtAbi, guaranteeRegistryAbi } from '@aetherpay/contracts';
import {
  addRootSignature,
  epochInputs,
  findGuarantee,
  guaranteeViews,
  ingestProbes,
  ingestReceipts,
  isAddress,
  linkRegistration,
  listGuarantees,
  payoutsFor,
  prepareClaims,
  reliability,
  RELIABILITY_RANGES,
  rootsToSign,
  runGuaranteeTick,
  type BondedChain,
  type PrismaClient,
  type ReliabilityRange,
} from '@aetherpay/db';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  encodeFunctionData,
  erc20Abi,
  keccak256,
  recoverMessageAddress,
  stringToHex,
  type Hex,
} from 'viem';
import { z } from 'zod';
import { requireApiKey, type AppVariables } from '../auth.js';
import type { Logger } from '../logger.js';
import { RateLimiter } from '../rate-limit.js';

export interface GuaranteeRouteDeps {
  prisma: PrismaClient;
  /** The contracts on Base; null when this deployment has no guarantee contracts configured. */
  chain: BondedChain | null;
  /** Public site URL (reliability pages). */
  siteUrl: string;
  parseBody: <T extends z.ZodType>(c: Context, schema: T) => Promise<z.output<T>>;
  /** Per-key limiter for server-key routes. */
  rateLimit: MiddlewareHandler<{ Variables: AppVariables }>;
  now?: () => Date;
}

const ID = /^[a-z0-9]{1,40}$|^\d{1,30}$/;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;

function clientIp(c: Context): string {
  return (
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? c.req.header('x-real-ip') ?? 'local'
  );
}

/** Signed monitor requests: the monitor's address, a recent time and its EIP-191 signature. */
function requireMonitor(prisma: PrismaClient, now: () => Date): MiddlewareHandler {
  return async (c, next) => {
    const address = c.req.header('x-monitor-address') ?? '';
    const time = Number(c.req.header('x-monitor-time') ?? 'NaN');
    const sig = c.req.header('x-monitor-signature') ?? '';
    if (!isAddress(address) || !Number.isInteger(time) || !/^0x[0-9a-fA-F]{130}$/.test(sig)) {
      throw new HTTPException(401, { message: 'Monitor requests must be signed' });
    }
    if (Math.abs(now().getTime() / 1000 - time) > MONITOR_AUTH_SKEW_SECONDS) {
      throw new HTTPException(401, { message: 'Monitor request time is too far from ours' });
    }
    const url = new URL(c.req.url);
    let signer: string;
    try {
      signer = await recoverMessageAddress({
        message: monitorAuthMessage(c.req.method, url.pathname + url.search, time),
        signature: sig as Hex,
      });
    } catch {
      throw new HTTPException(401, { message: 'Malformed monitor signature' });
    }
    if (signer.toLowerCase() !== address.toLowerCase()) {
      throw new HTTPException(401, { message: 'Monitor signature does not match' });
    }
    const m = await prisma.monitor.findUnique({ where: { address: address.toLowerCase() } });
    if (!m?.active) throw new HTTPException(403, { message: 'Unknown or inactive monitor' });
    c.set('monitor' as never, m as never);
    await next();
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono env works here
export function registerGuaranteeRoutes(app: Hono<any>, deps: GuaranteeRouteDeps): void {
  const { prisma, chain } = deps;
  const now = deps.now ?? (() => new Date());
  const view = { siteUrl: deps.siteUrl };
  const ipLimiter = new RateLimiter(5, 20);
  const byIp: MiddlewareHandler = async (c, next) => {
    if (!ipLimiter.take(clientIp(c)))
      throw new HTTPException(429, { message: 'Too many requests' });
    await next();
  };
  const needChain = (): BondedChain => {
    if (!chain) {
      throw new HTTPException(503, {
        message: 'Guarantee contracts are not configured on this server',
      });
    }
    return chain;
  };
  const guaranteeOr404 = async (id: string) => {
    const g = ID.test(id) ? await findGuarantee(prisma, id) : null;
    if (!g) throw new HTTPException(404, { message: 'No such guarantee' });
    return g;
  };

  // --- Public reads ----------------------------------------------------------------------
  app.get('/v1/guarantees', async (c) => {
    const url = c.req.query('url');
    const rows = await listGuarantees(prisma, url ? { url } : {});
    c.header('Cache-Control', 'public, max-age=60');
    return c.json({
      guarantees: await guaranteeViews(prisma, rows, { ...view, now: now() }),
      contracts: chain?.deployment ?? null,
    });
  });

  app.get('/v1/guarantees/:id', async (c) => {
    const g = await guaranteeOr404(c.req.param('id'));
    const [v] = await guaranteeViews(prisma, [g], { ...view, now: now() });
    c.header('Cache-Control', 'public, max-age=60');
    return c.json({ ...v, contracts: chain?.deployment ?? null });
  });

  app.get('/v1/guarantees/:id/reliability', async (c) => {
    const range = (c.req.query('range') ?? '30d') as ReliabilityRange;
    if (!(range in RELIABILITY_RANGES)) {
      throw new HTTPException(400, { message: 'range must be 7d, 30d or 90d' });
    }
    const g = await guaranteeOr404(c.req.param('id'));
    c.header('Cache-Control', 'public, max-age=60');
    return c.json(await reliability(prisma, g, range, { ...view, now: now() }));
  });

  app.get('/v1/payouts/:buyer', async (c) => {
    const buyer = c.req.param('buyer');
    if (!isAddress(buyer)) throw new HTTPException(400, { message: 'Not an address' });
    return c.json(await payoutsFor(prisma, buyer, now()));
  });

  // Claim calls for any wallet to send (the USDC always goes to the buyer), or queue them for
  // the relayer. Anyone may ask: a claim can only ever pay the buyer it names.
  app.post('/v1/payouts/:buyer/claim', byIp, async (c) => {
    const buyer = c.req.param('buyer');
    if (!isAddress(buyer)) throw new HTTPException(400, { message: 'Not an address' });
    const { relay } = await deps.parseBody(c, z.object({ relay: z.boolean().default(false) }));
    const ch = needChain();
    return c.json(
      await prepareClaims(prisma, ch.deployment, buyer, {
        relay,
        relayerAvailable: !!ch.writer,
        now: now(),
      }),
    );
  });

  // --- Receipts from buyer SDKs (signed; no key needed) ------------------------------------
  app.post('/v1/receipts', byIp, async (c) => {
    const { receipts } = await deps.parseBody(c, receiptBatchSchema);
    const r = await ingestReceipts(prisma, needChain(), receipts, now());
    return c.json({ ok: true, ...r });
  });

  // --- Providers ---------------------------------------------------------------------------
  const ownGuarantee = async (projectId: string, id: string) => {
    const g = ID.test(id) ? await findGuarantee(prisma, id, { includeDrafts: true }) : null;
    if (!g || g.provider.projectId !== projectId) {
      throw new HTTPException(404, { message: 'No such guarantee in this project' });
    }
    return g;
  };

  app.post(
    '/v1/guarantees/:id/link',
    requireApiKey(prisma, 'server'),
    deps.rateLimit,
    async (c) => {
      const { txHash } = await deps.parseBody(c, z.object({ txHash: z.string().regex(HEX32) }));
      const g = await ownGuarantee(c.var.auth.projectId, c.req.param('id'));
      const r = await linkRegistration(prisma, needChain(), g.id, txHash as Hex);
      if ('error' in r) throw new HTTPException(409, { message: r.error });
      return c.json({ ok: true, onchainId: r.onchainId.toString() });
    },
  );

  // Maintenance counts only once announced on chain; this checks the window and returns the
  // GuaranteeRegistry.announceMaintenance call for the provider wallet to send.
  app.post(
    '/v1/guarantees/:id/maintenance',
    requireApiKey(prisma, 'server'),
    deps.rateLimit,
    async (c) => {
      const body = await deps.parseBody(
        c,
        z.object({
          startsAt: z.iso.datetime(),
          endsAt: z.iso.datetime(),
          note: z.string().max(200).optional(),
        }),
      );
      const g = await ownGuarantee(c.var.auth.projectId, c.req.param('id'));
      if (g.onchainId === null)
        throw new HTTPException(409, { message: 'Register the guarantee first' });
      const existing = await prisma.maintenanceWindow.findMany({ where: { guaranteeId: g.id } });
      const w = { start: Date.parse(body.startsAt), end: Date.parse(body.endsAt) };
      if (w.start % 1000 !== 0 || w.end % 1000 !== 0) {
        throw new HTTPException(400, { message: 'Use whole seconds' });
      }
      const error = validateMaintenance(
        existing.map((x) => ({ start: x.startsAt.getTime(), end: x.endsAt.getTime() })),
        w,
        now().getTime(),
      );
      if (error) throw new HTTPException(400, { message: error });
      const ch = needChain();
      return c.json({
        ok: true,
        transaction: {
          to: ch.deployment.registry,
          data: encodeFunctionData({
            abi: guaranteeRegistryAbi,
            functionName: 'announceMaintenance',
            args: [g.onchainId, BigInt(w.start / 1000), BigInt(w.end / 1000)],
          }),
        },
      });
    },
  );

  // Providers dispute an epoch's results during the 24-hour challenge window. The dispute is
  // recorded here and returned as the two calls the provider wallet sends: approve the $25
  // fee, then DisputeCourt.raise with the evidence hash.
  app.post('/v1/disputes', requireApiKey(prisma, 'server'), deps.rateLimit, async (c) => {
    const body = await deps.parseBody(
      c,
      z
        .object({
          guaranteeId: z.string().min(1).max(40),
          epoch: z.number().int().min(0),
          reason: z.string().min(10).max(2000),
          evidenceUrl: z.url().optional(),
          /** keccak256 of the evidence bundle; computed from `evidence` when omitted. */
          evidenceHash: z.string().regex(HEX32).optional(),
          evidence: z.string().max(100_000).optional(),
        })
        .refine((b) => b.evidenceHash ?? b.evidence, { error: 'Send evidence or evidenceHash' }),
    );
    const g = await ownGuarantee(c.var.auth.projectId, body.guaranteeId);
    if (g.onchainId === null) throw new HTTPException(409, { message: 'Not registered on chain' });
    const r = await prisma.epochResult.findUnique({
      where: { guaranteeId_epoch: { guaranteeId: g.id, epoch: body.epoch } },
    });
    const t = now();
    if (r?.state !== 'CHALLENGE' || !r.challengeEndsAt || r.challengeEndsAt <= t) {
      throw new HTTPException(409, { message: 'This epoch is not in its challenge window' });
    }
    const evidenceHash = (body.evidenceHash ?? keccak256(stringToHex(body.evidence ?? ''))) as Hex;
    const ch = needChain();
    const dispute = await prisma.dispute.create({
      data: {
        guaranteeId: g.id,
        epoch: body.epoch,
        raisedBy: c.var.auth.projectId,
        evidenceHash,
        evidenceUrl: body.evidenceUrl ?? null,
        reason: body.reason,
        decideBy: new Date(t.getTime() + 72 * 3_600_000),
      },
    });
    return c.json({
      ok: true,
      dispute: { id: dispute.id, evidenceHash, decideBy: dispute.decideBy.toISOString() },
      transactions: [
        {
          to: ch.deployment.usdc,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'approve',
            args: [ch.deployment.disputeCourt, DISPUTE_FEE_MICROS],
          }),
        },
        {
          to: ch.deployment.disputeCourt,
          data: encodeFunctionData({
            abi: disputeCourtAbi,
            functionName: 'raise',
            args: [g.onchainId, BigInt(body.epoch), evidenceHash],
          }),
        },
      ],
    });
  });

  // --- Monitors ----------------------------------------------------------------------------
  const monitor = requireMonitor(prisma, now);

  app.get('/v1/monitor/targets', monitor, async (c) => {
    const rows = await prisma.guarantee.findMany({
      where: { onchainId: { not: null }, status: { in: ['ACTIVE', 'UNDER_BONDED'] } },
      select: {
        onchainId: true,
        endpointUrl: true,
        method: true,
        healthUrl: true,
        responseSchema: true,
        terms: true,
        pendingTerms: true,
        pendingFromEpoch: true,
      },
    });
    const t = now();
    return c.json({
      targets: rows.map((g) => {
        const terms = termsAt(g, epochOf(t, termsAt(g, 0).epochSeconds));
        return {
          guaranteeId: String(g.onchainId),
          endpointUrl: g.endpointUrl,
          method: g.method,
          healthUrl: g.healthUrl,
          responseSchema: g.responseSchema,
          p95LatencyMs: terms.p95LatencyMs,
        };
      }),
    });
  });

  app.post('/v1/monitor/probes', monitor, async (c) => {
    const batch = await deps.parseBody(c, probeBatchSchema);
    const signer = (c.var as { monitor: { address: string } }).monitor.address;
    if (batch.monitor.toLowerCase() !== signer) {
      throw new HTTPException(403, { message: 'Report for another monitor' });
    }
    const r = await ingestProbes(prisma, batch, now());
    if ('error' in r) throw new HTTPException(403, { message: r.error });
    return c.json({ ok: true, ...r });
  });

  app.get('/v1/monitor/roots', monitor, async (c) => {
    const me = (c.var as { monitor: { address: string } }).monitor.address;
    const roots: RootToSign[] = await rootsToSign(prisma, me);
    return c.json({ roots });
  });

  // What an epoch result was computed from, so a monitor can recompute it before signing.
  app.get('/v1/monitor/epochs/:id/:epoch', monitor, async (c) => {
    const g = await guaranteeOr404(c.req.param('id'));
    const epoch = Number(c.req.param('epoch'));
    if (!Number.isInteger(epoch) || epoch < 0)
      throw new HTTPException(400, { message: 'Bad epoch' });
    return c.json(await epochInputs(prisma, g, epoch));
  });

  app.post('/v1/monitor/roots/:id/:epoch/signature', monitor, async (c) => {
    const { signature } = await deps.parseBody(
      c,
      z.object({ signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }),
    );
    const me = (c.var as { monitor: { address: string } }).monitor.address;
    const r = await addRootSignature(prisma, needChain().deployment, {
      guaranteeId: c.req.param('id'),
      epoch: Number(c.req.param('epoch')),
      monitor: me,
      signature,
    });
    if ('error' in r) throw new HTTPException(409, { message: r.error });
    return c.json(r);
  });
}

/** The guarantee worker: one tick a minute (bonds, epochs, roots, finalization, claims). */
export function startGuaranteeWorker(opts: {
  prisma: PrismaClient;
  chain: BondedChain | null;
  feesEnabled: boolean;
  logger: Logger;
  intervalMs?: number;
}): { stop: () => Promise<void> } {
  const state = { stopped: false };
  const isStopped = (): boolean => state.stopped;
  let current: Promise<unknown> = Promise.resolve();
  const tick = async () => {
    if (isStopped()) return;
    current = runGuaranteeTick(opts.prisma, {
      chain: opts.chain,
      feesEnabled: opts.feesEnabled,
      log: (msg, err) => {
        opts.logger.warn({ err }, msg);
      },
    })
      .then((r) => {
        if (r.closed + r.submitted + r.finalized + r.relayed > 0)
          opts.logger.info(r, 'guarantee tick');
      })
      .catch((err: unknown) => {
        opts.logger.error({ err }, 'guarantee tick failed');
      });
    await current;
    if (!isStopped()) setTimeout(() => void tick(), opts.intervalMs ?? 60_000).unref();
  };
  void tick();
  return {
    stop: async () => {
      state.stopped = true;
      await current;
    },
  };
}
