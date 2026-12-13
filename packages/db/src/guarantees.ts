/**
 * Bonded guarantees, off chain: receipt and probe intake, epoch results, payout trees, and
 * the worker tick that keeps the database and the contracts in step. Shared by the API (which
 * runs the worker and serves the public endpoints) and the dashboard (which reads views).
 */
import {
  bpsToPct,
  coveredVolumeFee,
  epochEnd,
  epochOf,
  epochStart,
  EPOCH_ROOT_TYPES,
  microsToDecimal,
  monthOf,
  monthStart,
  parseUsd,
  probeMessage,
  receiptDomain,
  settlementDomain,
  termsAt,
  toOnchainTerms,
  verifyReceipt,
  type GuaranteeTerms,
  type ProbeReport,
  type SignedReceipt,
  computeEpoch,
  DISPUTE_FEE_MICROS,
  validateMaintenance,
  type EpochInputs,
  type BondFacts,
} from '@aetherpay/core';
import {
  bondVaultAbi,
  disputeCourtAbi,
  guaranteeRegistryAbi,
  settlementAbi,
  type BondedDeployment,
} from '@aetherpay/contracts';
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  keccak256,
  stringToHex,
  recoverMessageAddress,
  recoverTypedDataAddress,
  type Hex,
} from 'viem';
import type { BondedChain } from './bonded-chain.js';
import { enqueueEvent } from './events.js';
import type {
  EpochResult,
  Guarantee,
  Prisma,
  PrismaClient,
  Provider,
} from './generated/prisma/client.js';

const DAY_MS = 86_400_000;
export const RETENTION_DAYS = 180;
export const CHALLENGE_WINDOW_MS = DAY_MS;
export const CLAIM_PERIOD_MS = 90 * DAY_MS;
/** Epochs close this long after they end, so late probes and receipt batches arrive first. */
export const EPOCH_GRACE_MS = 10 * 60_000;
/** How far back the worker looks for epochs it has not closed (a day of hourly epochs). */
export const EPOCH_LOOKBACK = 24;
/** Receipts may arrive this long after the call, as long as the epoch is still open. */
const RECEIPT_CLOCK_SKEW_MS = 5 * 60_000;
/** Probes older than this are refused (a monitor that was offline re-sends within it). */
const PROBE_MAX_AGE_MS = 2 * 3_600_000;

type GuaranteeWithProvider = Guarantee & { provider: Provider };
type Tx = Prisma.TransactionClient | PrismaClient;

// ---------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------

export interface GuaranteeScore {
  uptimePct: string | null;
  p95LatencyMs: number | null;
  errorRatePct: string | null;
  epochs: number;
  breachedEpochs: number;
  minutesObserved: number;
  downMinutes: number;
  paidOutUsd: string;
}

/** A guarantee as the public API, the MCP server and the dashboard show it. */
export interface GuaranteeView {
  id: string;
  onchainId: string | null;
  name: string;
  endpointUrl: string;
  method: string;
  healthUrl: string;
  status: Guarantee['status'];
  /** Registered, not paused and bonded at or above the floor: shows the bonded badge. */
  bonded: boolean;
  bondUsd: string;
  minBondUsd: string;
  signerAddress: string;
  provider: { name: string; ownerAddress: string; listingUrl: string | null };
  terms: {
    uptimePct: string;
    p95LatencyMs: number;
    maxErrorRatePct: string;
    maxSchemaFailPct: string;
    payoutMultiple: number;
    epochCapUsd: string;
    epochSeconds: number;
  };
  pendingTerms: { fromEpoch: number; terms: GuaranteeView['terms'] } | null;
  score30d: GuaranteeScore | null;
  reliabilityUrl: string;
}

function termsView(t: GuaranteeTerms): GuaranteeView['terms'] {
  return {
    uptimePct: bpsToPct(t.uptimeTargetBps),
    p95LatencyMs: t.p95LatencyMs,
    maxErrorRatePct: bpsToPct(t.maxErrorRateBps),
    maxSchemaFailPct: bpsToPct(t.maxSchemaFailBps),
    payoutMultiple: t.payoutMultiple,
    epochCapUsd: t.epochCapUsd,
    epochSeconds: t.epochSeconds,
  };
}

/** Summary of a set of epoch results (the reliability score). */
export function scoreOf(
  rows: readonly Pick<
    EpochResult,
    | 'minutesObserved'
    | 'downMinutes'
    | 'p95LatencyMs'
    | 'errorRateBps'
    | 'breached'
    | 'state'
    | 'totalPayoutMicros'
  >[],
): GuaranteeScore | null {
  if (rows.length === 0) return null;
  const observed = rows.reduce((n, r) => n + r.minutesObserved, 0);
  const down = rows.reduce((n, r) => n + r.downMinutes, 0);
  const latencies = rows
    .flatMap((r) => (r.p95LatencyMs === null ? [] : [r.p95LatencyMs]))
    .sort((a, b) => a - b);
  const errorRows = rows.filter((r) => r.minutesObserved > 0);
  const paid = rows
    .filter((r) => r.state !== 'VOIDED')
    .reduce((n, r) => n + r.totalPayoutMicros, 0n);
  return {
    uptimePct:
      observed > 0 ? (((observed - down) / observed) * 100).toFixed(3).replace(/\.?0+$/, '') : null,
    // The middle epoch's p95: a typical epoch, not the single worst one.
    p95LatencyMs:
      latencies.length > 0 ? (latencies[Math.floor(latencies.length / 2)] ?? null) : null,
    errorRatePct:
      errorRows.length > 0
        ? bpsToPct(Math.round(errorRows.reduce((n, r) => n + r.errorRateBps, 0) / errorRows.length))
        : null,
    epochs: rows.length,
    breachedEpochs: rows.filter((r) => r.breached).length,
    minutesObserved: observed,
    downMinutes: down,
    paidOutUsd: microsToDecimal(paid),
  };
}

export interface ViewOptions {
  /** Public base URL of the dashboard (reliability pages live there). */
  siteUrl: string;
  now?: Date;
}

export async function guaranteeViews(
  db: PrismaClient,
  guarantees: readonly GuaranteeWithProvider[],
  opts: ViewOptions,
): Promise<GuaranteeView[]> {
  const now = opts.now ?? new Date();
  const ids = guarantees.map((g) => g.id);
  const results =
    ids.length === 0
      ? []
      : await db.epochResult.findMany({
          where: {
            guaranteeId: { in: ids },
            createdAt: { gte: new Date(now.getTime() - 30 * DAY_MS) },
          },
          select: {
            guaranteeId: true,
            minutesObserved: true,
            downMinutes: true,
            p95LatencyMs: true,
            errorRateBps: true,
            breached: true,
            state: true,
            totalPayoutMicros: true,
          },
        });
  const site = opts.siteUrl.replace(/\/$/, '');
  return guarantees.map((g) => {
    const current = termsAt({ ...g, pendingTerms: null, pendingFromEpoch: null }, 0);
    const epochNow = epochOf(now, current.epochSeconds);
    const inForce = termsAt(g, epochNow);
    const minBond = parseUsd(inForce.minBondUsd);
    const pending =
      g.pendingTerms && g.pendingFromEpoch !== null && g.pendingFromEpoch > epochNow
        ? { fromEpoch: g.pendingFromEpoch, terms: termsView(termsAt(g, g.pendingFromEpoch)) }
        : null;
    return {
      id: g.id,
      onchainId: g.onchainId === null ? null : g.onchainId.toString(),
      name: g.name,
      endpointUrl: g.endpointUrl,
      method: g.method,
      healthUrl: g.healthUrl,
      status: g.status,
      bonded: g.status === 'ACTIVE' && g.onchainId !== null && g.bondMicros >= minBond,
      bondUsd: microsToDecimal(g.bondMicros),
      minBondUsd: inForce.minBondUsd,
      signerAddress: g.signerAddress,
      provider: {
        name: g.provider.name,
        ownerAddress: g.provider.ownerAddress,
        listingUrl: g.provider.privexListingUrl,
      },
      terms: termsView(inForce),
      pendingTerms: pending,
      score30d: scoreOf(results.filter((r) => r.guaranteeId === g.id)),
      reliabilityUrl: `${site}/guarantees/${g.id}`,
    };
  });
}

/** Strips the fragment and a trailing slash so listings and lookups agree on a URL. */
export function normalizeEndpointUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = '';
  if (u.pathname.length > 1 && u.pathname.endsWith('/'))
    u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString();
}

/** Finds guarantees by id (cuid or on-chain number). Drafts are never public. */
export async function findGuarantee(
  db: PrismaClient,
  id: string,
  opts: { includeDrafts?: boolean } = {},
): Promise<GuaranteeWithProvider | null> {
  const where: Prisma.GuaranteeWhereInput = /^\d{1,30}$/.test(id)
    ? { onchainId: BigInt(id) }
    : { id };
  const g = await db.guarantee.findFirst({ where, include: { provider: true } });
  if (!g || (!opts.includeDrafts && (g.status === 'DRAFT' || g.onchainId === null))) return null;
  return g;
}

/** Public list, optionally for one endpoint URL (an exact match, then the URL without its query). */
export async function listGuarantees(
  db: PrismaClient,
  opts: { url?: string; limit?: number } = {},
): Promise<GuaranteeWithProvider[]> {
  const base: Prisma.GuaranteeWhereInput = { status: { not: 'DRAFT' }, onchainId: { not: null } };
  if (opts.url) {
    let url: string;
    try {
      url = normalizeEndpointUrl(opts.url);
    } catch {
      return [];
    }
    const exact = await db.guarantee.findMany({
      where: { ...base, endpointUrl: url },
      include: { provider: true },
    });
    if (exact.length > 0) return exact;
    const noQuery = url.split('?')[0] ?? url;
    return db.guarantee.findMany({
      where: { ...base, endpointUrl: noQuery },
      include: { provider: true },
    });
  }
  return db.guarantee.findMany({
    where: base,
    include: { provider: true },
    orderBy: [{ bondMicros: 'desc' }, { createdAt: 'asc' }],
    take: opts.limit ?? 200,
  });
}

/**
 * What a `requireBond` payment rule checks, for the endpoint a payment goes to: the guarantee
 * covering that URL and method (an exact match, then the URL without its query), or null if
 * none does. Several matches (two providers on one URL) resolve to the strongest bond.
 */
export async function bondFactsFor(
  db: Tx,
  rawUrl: string,
  method: string,
  now: Date = new Date(),
): Promise<BondFacts | null> {
  let url: string;
  try {
    url = normalizeEndpointUrl(rawUrl);
  } catch {
    return null;
  }
  const base: Prisma.GuaranteeWhereInput = {
    status: { not: 'DRAFT' },
    onchainId: { not: null },
    method: method.toUpperCase(),
  };
  let found = await db.guarantee.findMany({ where: { ...base, endpointUrl: url } });
  const noQuery = url.split('?')[0] ?? url;
  if (found.length === 0 && noQuery !== url) {
    found = await db.guarantee.findMany({ where: { ...base, endpointUrl: noQuery } });
  }
  if (found.length === 0) return null;

  const facts = found.map((g) => {
    const current = termsAt({ ...g, pendingTerms: null, pendingFromEpoch: null }, 0);
    const inForce = termsAt(g, epochOf(now, current.epochSeconds));
    const bonded =
      g.status === 'ACTIVE' && g.onchainId !== null && g.bondMicros >= parseUsd(inForce.minBondUsd);
    return { g, bonded };
  });
  facts.sort(
    (a, b) =>
      Number(b.bonded) - Number(a.bonded) ||
      (b.g.bondMicros > a.g.bondMicros ? 1 : b.g.bondMicros < a.g.bondMicros ? -1 : 0),
  );
  const best = facts[0];
  if (!best) return null;

  const rows = await db.epochResult.findMany({
    where: {
      guaranteeId: best.g.id,
      createdAt: { gte: new Date(now.getTime() - 30 * DAY_MS) },
    },
    select: {
      minutesObserved: true,
      downMinutes: true,
      p95LatencyMs: true,
      errorRateBps: true,
      breached: true,
      state: true,
      totalPayoutMicros: true,
    },
  });
  const uptime = scoreOf(rows)?.uptimePct ?? null;
  return {
    guaranteeId: best.g.id,
    bonded: best.bonded,
    bondMicros: best.g.bondMicros,
    uptimePct30d: uptime === null ? null : Number(uptime),
  };
}

export interface EpochView {
  epoch: number;
  start: string;
  end: string;
  minutesObserved: number;
  downMinutes: number;
  uptimePct: string | null;
  p95LatencyMs: number | null;
  errorRatePct: string;
  schemaFailPct: string;
  breached: boolean;
  breaches: string[];
  coveredUsd: string;
  payoutUsd: string;
  state: EpochResult['state'];
  merkleRoot: string | null;
  rootTx: string | null;
}

export const RELIABILITY_RANGES = { '7d': 7, '30d': 30, '90d': 90 } as const;
export type ReliabilityRange = keyof typeof RELIABILITY_RANGES;

export async function reliability(
  db: PrismaClient,
  g: GuaranteeWithProvider,
  range: ReliabilityRange,
  opts: ViewOptions,
): Promise<{
  guarantee: GuaranteeView;
  range: ReliabilityRange;
  summary: GuaranteeScore | null;
  epochs: EpochView[];
}> {
  const now = opts.now ?? new Date();
  const terms = termsAt(g, 0);
  const fromEpoch = epochOf(now.getTime() - RELIABILITY_RANGES[range] * DAY_MS, terms.epochSeconds);
  const rows = await db.epochResult.findMany({
    where: { guaranteeId: g.id, epoch: { gte: fromEpoch } },
    orderBy: { epoch: 'desc' },
  });
  const [view] = await guaranteeViews(db, [g], opts);
  return {
    guarantee: view as GuaranteeView,
    range,
    summary: scoreOf(rows),
    epochs: rows.map((r) => ({
      epoch: r.epoch,
      start: epochStart(r.epoch, terms.epochSeconds).toISOString(),
      end: epochEnd(r.epoch, terms.epochSeconds).toISOString(),
      minutesObserved: r.minutesObserved,
      downMinutes: r.downMinutes,
      uptimePct:
        r.minutesObserved > 0
          ? (((r.minutesObserved - r.downMinutes) / r.minutesObserved) * 100)
              .toFixed(2)
              .replace(/\.?0+$/, '')
          : null,
      p95LatencyMs: r.p95LatencyMs,
      errorRatePct: bpsToPct(r.errorRateBps),
      schemaFailPct: bpsToPct(r.schemaFailBps),
      breached: r.breached,
      breaches: r.breaches,
      coveredUsd: microsToDecimal(r.coveredMicros),
      payoutUsd: microsToDecimal(r.totalPayoutMicros),
      state: r.state,
      merkleRoot: r.merkleRoot,
      rootTx: r.rootTx,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------------------------

export type PayoutState = 'pending' | 'claimable' | 'claimed' | 'expired' | 'voided';

export interface PayoutView {
  guaranteeId: string;
  onchainId: string | null;
  guaranteeName: string;
  epoch: number;
  amountUsd: string;
  state: PayoutState;
  claimable: boolean;
  relay: boolean;
  claimedTx: string | null;
  expiresAt: string | null;
}

export function isAddress(a: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(a);
}

function payoutState(
  p: { claimedTx: string | null; expiresAt: Date | null },
  epochState: EpochResult['state'] | undefined,
  now: Date,
): PayoutState {
  if (p.claimedTx) return 'claimed';
  if (epochState === 'VOIDED') return 'voided';
  if (epochState !== 'FINALIZED') return 'pending';
  if (p.expiresAt && p.expiresAt <= now) return 'expired';
  return 'claimable';
}

async function payoutRows(db: PrismaClient, buyer: string, now: Date) {
  const payouts = await db.payout.findMany({
    where: { buyerAddress: buyer.toLowerCase() },
    include: { guarantee: { select: { name: true, onchainId: true } } },
    orderBy: [{ createdAt: 'desc' }],
    take: 500,
  });
  const keys = payouts.map((p) => ({ guaranteeId: p.guaranteeId, epoch: p.epoch }));
  const epochs =
    keys.length === 0
      ? []
      : await db.epochResult.findMany({
          where: { OR: keys },
          select: { guaranteeId: true, epoch: true, state: true },
        });
  const stateOf = new Map(epochs.map((e) => [`${e.guaranteeId}:${String(e.epoch)}`, e.state]));
  return payouts.map((p) => ({
    row: p,
    state: payoutState(p, stateOf.get(`${p.guaranteeId}:${String(p.epoch)}`), now),
  }));
}

export async function payoutsFor(
  db: PrismaClient,
  buyer: string,
  now = new Date(),
): Promise<{
  buyer: string;
  claimableUsd: string;
  pendingUsd: string;
  claimedUsd: string;
  payouts: PayoutView[];
}> {
  const rows = await payoutRows(db, buyer, now);
  const sum = (s: PayoutState) =>
    microsToDecimal(rows.filter((r) => r.state === s).reduce((n, r) => n + r.row.amountMicros, 0n));
  return {
    buyer: buyer.toLowerCase(),
    claimableUsd: sum('claimable'),
    pendingUsd: sum('pending'),
    claimedUsd: sum('claimed'),
    payouts: rows.map(({ row: p, state }) => ({
      guaranteeId: p.guaranteeId,
      onchainId: p.guarantee.onchainId === null ? null : p.guarantee.onchainId.toString(),
      guaranteeName: p.guarantee.name,
      epoch: p.epoch,
      amountUsd: microsToDecimal(p.amountMicros),
      state,
      claimable: state === 'claimable',
      relay: p.relay,
      claimedTx: p.claimedTx,
      expiresAt: p.expiresAt?.toISOString() ?? null,
    })),
  };
}

export interface ClaimCall {
  guaranteeId: string;
  epoch: number;
  amountUsd: string;
  /** Settlement.claim, ready to send from any wallet (the USDC goes to the buyer). */
  to: string;
  data: Hex;
  proof: Hex[];
}

/**
 * Everything a buyer can claim now: one Settlement.claim call per payout. With `relay`, the
 * payouts are queued for the relayer instead (it sends the same calls and pays the gas).
 */
export async function prepareClaims(
  db: PrismaClient,
  deployment: BondedDeployment,
  buyer: string,
  opts: { relay: boolean; relayerAvailable: boolean; now?: Date },
): Promise<{ claims: ClaimCall[]; totalUsd: string; relayed: boolean }> {
  const now = opts.now ?? new Date();
  const rows = (await payoutRows(db, buyer, now)).filter((r) => r.state === 'claimable');
  const claims: ClaimCall[] = rows.flatMap(({ row: p }) => {
    if (p.guarantee.onchainId === null) return [];
    const proof = p.proof as Hex[];
    return [
      {
        guaranteeId: p.guaranteeId,
        epoch: p.epoch,
        amountUsd: microsToDecimal(p.amountMicros),
        to: deployment.settlement,
        proof,
        data: encodeFunctionData({
          abi: settlementAbi,
          functionName: 'claim',
          args: [
            p.guarantee.onchainId,
            BigInt(p.epoch),
            getAddress(p.buyerAddress),
            p.amountMicros,
            proof,
          ],
        }),
      },
    ];
  });
  const relayed = opts.relay && opts.relayerAvailable && claims.length > 0;
  if (relayed) {
    await db.payout.updateMany({
      where: { id: { in: rows.map((r) => r.row.id) }, claimedTx: null },
      data: { relay: true },
    });
  }
  return {
    claims,
    totalUsd: microsToDecimal(rows.reduce((n, r) => n + r.row.amountMicros, 0n)),
    relayed,
  };
}

// ---------------------------------------------------------------------------------------------
// Intake: receipts and probes
// ---------------------------------------------------------------------------------------------

export interface IntakeResult {
  accepted: number;
  rejected: { index: number; reason: string }[];
}

/**
 * Receipts from buyer SDKs. Each must carry a valid buyer signature, a provider signature
 * from the registered signing key when present, and a real USDC payment on Base from the
 * buyer to the provider. One receipt per payment, ever.
 */
export async function ingestReceipts(
  db: PrismaClient,
  chain: BondedChain,
  receipts: readonly SignedReceipt[],
  now = new Date(),
): Promise<IntakeResult> {
  const out: IntakeResult = { accepted: 0, rejected: [] };
  const domain = receiptDomain(chain.deployment.chainId, chain.deployment.registry);
  const byId = new Map<
    string,
    | (GuaranteeWithProvider & { provider: Provider & { project: { payToEvm: string | null } } })
    | null
  >();

  for (const [index, r] of receipts.entries()) {
    const reject = (reason: string) => out.rejected.push({ index, reason });
    let g = byId.get(r.guaranteeId);
    if (g === undefined) {
      g = await db.guarantee.findFirst({
        where: { onchainId: BigInt(r.guaranteeId), status: { not: 'DRAFT' } },
        include: { provider: { include: { project: { select: { payToEvm: true } } } } },
      });
      byId.set(r.guaranteeId, g);
    }
    if (!g) {
      reject('Unknown guarantee');
      continue;
    }
    if (r.tStart > now.getTime() + RECEIPT_CLOCK_SKEW_MS) {
      reject('Call is in the future');
      continue;
    }
    const terms = termsAt(g, 0);
    const epoch = epochOf(r.tStart, terms.epochSeconds);
    if (epochEnd(epoch, terms.epochSeconds).getTime() + EPOCH_GRACE_MS <= now.getTime()) {
      reject('Epoch already closed');
      continue;
    }
    const buyer = r.buyer.toLowerCase();
    const self = [g.provider.ownerAddress, g.signerAddress, g.provider.project.payToEvm]
      .filter((a): a is string => !!a)
      .map((a) => a.toLowerCase());
    if (self.includes(buyer)) {
      reject('The provider cannot be its own buyer');
      continue;
    }
    const check = await verifyReceipt(r, { domain, providerSigner: g.signerAddress });
    if (!check.ok) {
      reject(check.reason);
      continue;
    }
    const exists = await db.receipt.findUnique({
      where: { paymentTx: r.paymentTx.toLowerCase() },
      select: { id: true },
    });
    if (exists) {
      reject('Payment already has a receipt');
      continue;
    }
    const transfers = await chain.usdcTransfers(r.paymentTx as Hex);
    const payees = [g.provider.project.payToEvm, g.provider.ownerAddress]
      .filter((a): a is string => !!a)
      .map((a) => a.toLowerCase());
    const paid = (transfers ?? [])
      .filter((t) => t.from.toLowerCase() === buyer && payees.includes(t.to.toLowerCase()))
      .reduce((n, t) => n + t.value, 0n);
    if (transfers === null || paid < BigInt(r.amount) || BigInt(r.amount) === 0n) {
      reject('No matching USDC payment from the buyer to the provider in that transaction');
      continue;
    }
    try {
      await db.receipt.create({
        data: {
          guaranteeId: g.id,
          epoch,
          requestHash: r.requestHash.toLowerCase(),
          paymentTx: r.paymentTx.toLowerCase(),
          buyerAddress: buyer,
          amountMicros: BigInt(r.amount),
          tStart: new Date(r.tStart),
          tEnd: new Date(r.tEnd),
          latencyMs: Math.min(r.tEnd - r.tStart, 2_147_483_647),
          status: r.status,
          schemaOk: r.schemaOk,
          providerSig: r.provider?.signature ?? null,
          buyerSig: r.buyerSig,
        },
      });
      out.accepted++;
    } catch {
      reject('Payment already has a receipt');
    }
  }
  return out;
}

/** Probe reports from a registered, active monitor; each probe carries its own signature. */
export async function ingestProbes(
  db: PrismaClient,
  batch: { monitor: string; region: string; probes: readonly ProbeReport[] },
  now = new Date(),
): Promise<IntakeResult | { error: string }> {
  const monitor = await db.monitor.findUnique({ where: { address: batch.monitor.toLowerCase() } });
  if (!monitor?.active) return { error: 'Unknown or inactive monitor' };
  if (monitor.region !== batch.region)
    return { error: `This monitor reports from ${monitor.region}` };

  const out: IntakeResult = { accepted: 0, rejected: [] };
  const ids = [...new Set(batch.probes.map((p) => p.guaranteeId))].filter((id) =>
    /^\d{1,30}$/.test(id),
  );
  const guarantees = await db.guarantee.findMany({
    where: { onchainId: { in: ids.map((id) => BigInt(id)) } },
    select: { id: true, onchainId: true },
  });
  const local = new Map(guarantees.map((g) => [String(g.onchainId), g.id]));
  const rows: Prisma.ProbeCreateManyInput[] = [];
  for (const [index, p] of batch.probes.entries()) {
    const gid = local.get(p.guaranteeId);
    if (!gid) {
      out.rejected.push({ index, reason: 'Unknown guarantee' });
      continue;
    }
    if (p.at > now.getTime() || p.at < now.getTime() - PROBE_MAX_AGE_MS) {
      out.rejected.push({ index, reason: 'Probe time is outside the accepted window' });
      continue;
    }
    const { signature, ...body } = p;
    let signer: string;
    try {
      signer = await recoverMessageAddress({
        message: probeMessage(batch.region, body),
        signature: signature as Hex,
      });
    } catch {
      out.rejected.push({ index, reason: 'Malformed signature' });
      continue;
    }
    if (signer.toLowerCase() !== monitor.address) {
      out.rejected.push({ index, reason: 'Signature is not from this monitor' });
      continue;
    }
    rows.push({
      guaranteeId: gid,
      monitorId: monitor.id,
      region: monitor.region,
      at: new Date(p.at),
      kind: p.kind,
      status: p.status,
      ok: p.ok,
      latencyMs: p.latencyMs,
      schemaOk: p.schemaOk,
      signature,
    });
  }
  if (rows.length > 0) {
    const r = await db.probe.createMany({ data: rows, skipDuplicates: true });
    out.accepted = r.count;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Epoch results
// ---------------------------------------------------------------------------------------------

/** Everything an epoch result is computed from (served to monitors so they can recompute it). */
export async function epochInputs(
  db: PrismaClient,
  g: Guarantee,
  epoch: number,
): Promise<EpochInputs> {
  if (g.onchainId === null) throw new Error('Guarantee is not registered on chain');
  const terms = termsAt(g, epoch);
  const start = epochStart(epoch, terms.epochSeconds);
  const end = epochEnd(epoch, terms.epochSeconds);
  const [probes, receipts, windows, regions, prior] = await Promise.all([
    db.probe.findMany({
      where: { guaranteeId: g.id, at: { gte: start, lt: end } },
      orderBy: { at: 'asc' },
    }),
    db.receipt.findMany({ where: { guaranteeId: g.id, epoch }, orderBy: { tStart: 'asc' } }),
    db.maintenanceWindow.findMany({
      where: { guaranteeId: g.id, startsAt: { lt: end }, endsAt: { gt: start } },
    }),
    db.monitor.findMany({
      where: { active: true },
      distinct: ['region'],
      select: { region: true },
    }),
    db.epochResult.aggregate({
      where: {
        guaranteeId: g.id,
        epoch: { lt: epoch, gte: epochOf(monthStart(monthOf(start)), terms.epochSeconds) },
        state: { not: 'VOIDED' },
      },
      _sum: { downMinutes: true },
    }),
  ]);
  return {
    guaranteeId: g.id,
    onchainId: g.onchainId.toString(),
    epoch,
    terms,
    activeRegions: regions.length,
    priorMonthDownMinutes: prior._sum.downMinutes ?? 0,
    maintenance: windows.map((w) => ({ start: w.startsAt.getTime(), end: w.endsAt.getTime() })),
    probes: probes.map((p) => ({
      region: p.region,
      at: p.at.getTime(),
      kind: p.kind === 'paid' ? 'paid' : 'health',
      ok: p.ok,
      status: p.status,
      latencyMs: p.latencyMs,
      schemaOk: p.schemaOk,
    })),
    receipts: receipts.map((r) => ({
      buyer: r.buyerAddress,
      at: r.tStart.getTime(),
      amountMicros: r.amountMicros.toString(),
      status: r.status,
      schemaOk: r.schemaOk,
      providerSigned: r.providerSig !== null,
    })),
  };
}

export interface CloseOptions {
  feesEnabled: boolean;
  now?: Date;
}

/** Computes and stores an epoch's result and payout rows. Idempotent: a closed epoch stays closed. */
export async function closeEpoch(
  db: PrismaClient,
  g: GuaranteeWithProvider,
  epoch: number,
  opts: CloseOptions,
): Promise<EpochResult> {
  const existing = await db.epochResult.findUnique({
    where: { guaranteeId_epoch: { guaranteeId: g.id, epoch } },
  });
  if (existing) return existing;
  const inputs = await epochInputs(db, g, epoch);
  const { outcome, tree } = computeEpoch(inputs);
  const fee = opts.feesEnabled ? coveredVolumeFee(outcome.coveredMicros) : 0n;
  const hasPayouts = tree.total > 0n;
  const now = opts.now ?? new Date();

  const result = await db.$transaction(async (tx) => {
    const row = await tx.epochResult.create({
      data: {
        guaranteeId: g.id,
        epoch,
        minutesObserved: outcome.minutesObserved,
        downMinutes: outcome.downMinutes,
        monthDownMinutes: outcome.monthDownMinutes,
        p95LatencyMs: outcome.p95LatencyMs,
        errorRateBps: outcome.errorRateBps,
        schemaFailBps: outcome.schemaFailBps,
        breached: outcome.breached,
        breaches: outcome.breaches,
        coveredMicros: outcome.coveredMicros,
        breachedSpendMicros: [...outcome.breachedSpend.values()].reduce((n, v) => n + v, 0n),
        totalPayoutMicros: tree.total,
        feeMicros: fee,
        merkleRoot: hasPayouts ? tree.root : null,
        // Nothing to settle on chain: the epoch is final as soon as it is computed.
        state: hasPayouts ? 'COMPUTED' : 'FINALIZED',
        finalizedAt: hasPayouts ? null : now,
      },
    });
    if (hasPayouts) {
      await tx.payout.createMany({
        data: tree.entries.map((e) => ({
          guaranteeId: g.id,
          epoch,
          buyerAddress: e.buyer.toLowerCase(),
          amountMicros: e.amount,
          proof: e.proof,
        })),
        skipDuplicates: true,
      });
    }
    await tx.bondSnapshot.upsert({
      where: { guaranteeId_epoch: { guaranteeId: g.id, epoch } },
      create: {
        guaranteeId: g.id,
        epoch,
        bondMicros: g.bondMicros,
        underBonded: g.bondMicros < parseUsd(inputs.terms.minBondUsd),
      },
      update: {},
    });
    if (outcome.breached) {
      await enqueueEvent(
        tx,
        g.provider.projectId,
        'guarantee.breached',
        {
          guaranteeId: g.id,
          guaranteeName: g.name,
          epoch,
          breaches: outcome.breaches,
          downMinutes: outcome.downMinutes,
          p95LatencyMs: outcome.p95LatencyMs,
          errorRatePct: bpsToPct(outcome.errorRateBps),
          usd: microsToDecimal(tree.total),
        },
        now,
      );
    }
    return row;
  });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Monitor signatures over epoch roots
// ---------------------------------------------------------------------------------------------

export function epochRootMessage(
  g: { onchainId: bigint },
  r: Pick<EpochResult, 'epoch' | 'merkleRoot' | 'totalPayoutMicros' | 'coveredMicros'>,
) {
  if (!r.merkleRoot) throw new Error('Epoch has no root');
  return {
    guaranteeId: g.onchainId,
    epoch: BigInt(r.epoch),
    root: r.merkleRoot as Hex,
    total: r.totalPayoutMicros,
    coveredVolume: r.coveredMicros,
  };
}

/** Roots that still need this monitor's signature. */
export async function rootsToSign(db: PrismaClient, monitorAddress: string, limit = 50) {
  const rows = await db.epochResult.findMany({
    where: { state: 'COMPUTED', merkleRoot: { not: null } },
    include: { guarantee: { select: { id: true, onchainId: true } } },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  const me = monitorAddress.toLowerCase();
  return rows
    .filter(
      (r) =>
        r.guarantee.onchainId !== null &&
        !(me in ((r.monitorSigs ?? {}) as Record<string, string>)),
    )
    .slice(0, limit)
    .map((r) => {
      const m = epochRootMessage({ onchainId: r.guarantee.onchainId as bigint }, r);
      return {
        guaranteeId: r.guarantee.id,
        onchainId: m.guaranteeId.toString(),
        epoch: r.epoch,
        root: m.root,
        total: m.total.toString(),
        coveredVolume: m.coveredVolume.toString(),
      };
    });
}

export async function addRootSignature(
  db: PrismaClient,
  deployment: BondedDeployment,
  input: { guaranteeId: string; epoch: number; monitor: string; signature: string },
): Promise<{ ok: true; signatures: number } | { error: string }> {
  const monitor = await db.monitor.findUnique({ where: { address: input.monitor.toLowerCase() } });
  if (!monitor?.active) return { error: 'Unknown or inactive monitor' };
  const g = await findGuarantee(db, input.guaranteeId);
  if (!g?.onchainId) return { error: 'Unknown guarantee' };
  const r = await db.epochResult.findUnique({
    where: { guaranteeId_epoch: { guaranteeId: g.id, epoch: input.epoch } },
  });
  if (r?.state !== 'COMPUTED' || !r.merkleRoot)
    return { error: 'This epoch is not waiting for signatures' };
  let signer: string;
  try {
    signer = await recoverTypedDataAddress({
      domain: settlementDomain(deployment.chainId, deployment.settlement),
      types: EPOCH_ROOT_TYPES,
      primaryType: 'EpochRoot',
      message: epochRootMessage({ onchainId: g.onchainId }, r),
      signature: input.signature as Hex,
    });
  } catch {
    return { error: 'Malformed signature' };
  }
  if (signer.toLowerCase() !== monitor.address)
    return { error: 'Signature is not from this monitor' };
  const sigs = {
    ...((r.monitorSigs ?? {}) as Record<string, string>),
    [monitor.address]: input.signature,
  };
  await db.epochResult.update({ where: { id: r.id }, data: { monitorSigs: sigs } });
  return { ok: true, signatures: Object.keys(sigs).length };
}

/** Two thirds of the active monitors, rounded up (Settlement checks the same on chain). */
export function signatureThreshold(activeMonitors: number): number {
  return Math.ceil((activeMonitors * 2) / 3);
}

// ---------------------------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------------------------

export interface TickOptions {
  chain: BondedChain | null;
  feesEnabled: boolean;
  now?: Date;
  log?: (msg: string, err?: unknown) => void;
}

export interface TickReport {
  synced: number;
  closed: number;
  submitted: number;
  finalized: number;
  relayed: number;
  pruned: number;
}

/** Status a guarantee should have given the chain. */
function statusFor(paused: boolean, bond: bigint, minBond: bigint): Guarantee['status'] {
  if (paused) return 'PAUSED';
  return bond < minBond ? 'UNDER_BONDED' : 'ACTIVE';
}

async function syncGuarantee(
  db: PrismaClient,
  chain: BondedChain,
  g: GuaranteeWithProvider,
  now: Date,
) {
  if (g.onchainId === null) return false;
  const [bond, paused, signer] = await Promise.all([
    chain.bondOf(g.onchainId),
    chain.isPaused(g.onchainId),
    chain.signerOf(g.onchainId),
  ]);
  const terms = termsAt(g, epochOf(now, termsAt(g, 0).epochSeconds));
  const status = statusFor(paused, bond, parseUsd(terms.minBondUsd));
  if (status !== g.status && status === 'UNDER_BONDED') {
    await enqueueEvent(
      db,
      g.provider.projectId,
      'guarantee.under_bonded',
      {
        guaranteeId: g.id,
        guaranteeName: g.name,
        bondUsd: microsToDecimal(bond),
        minBondUsd: terms.minBondUsd,
      },
      now,
    );
  }
  if (
    status !== g.status ||
    bond !== g.bondMicros ||
    getAddress(signer) !== getAddress(g.signerAddress)
  ) {
    await db.guarantee.update({
      where: { id: g.id },
      data: { status, bondMicros: bond, signerAddress: getAddress(signer) },
    });
    g.status = status;
    g.bondMicros = bond;
    g.signerAddress = getAddress(signer);
  }
  // Only windows announced on chain (24 hours ahead, 4 hours a month) count as maintenance.
  const windows = await chain.maintenanceWindows(g.onchainId);
  if (windows.length > 0) {
    const known = await db.maintenanceWindow.findMany({
      where: { guaranteeId: g.id },
      select: { startsAt: true, endsAt: true },
    });
    const have = new Set(
      known.map((w) => `${String(w.startsAt.getTime())}-${String(w.endsAt.getTime())}`),
    );
    const missing = windows.filter((w) => !have.has(`${String(w.start)}-${String(w.end)}`));
    if (missing.length > 0) {
      await db.maintenanceWindow.createMany({
        data: missing.map((w) => ({
          guaranteeId: g.id,
          startsAt: new Date(w.start),
          endsAt: new Date(w.end),
          note: 'Announced on chain',
        })),
      });
    }
  }
  return true;
}

/** Closes the open disputes of an epoch once the chain shows the outcome. */
async function settleDisputes(
  db: PrismaClient,
  r: EpochResult & { guarantee: GuaranteeWithProvider },
  upheld: boolean,
  now: Date,
): Promise<void> {
  const open = await db.dispute.findMany({
    where: { guaranteeId: r.guaranteeId, epoch: r.epoch, outcome: 'PENDING' },
  });
  for (const d of open) {
    await db.dispute.update({
      where: { id: d.id },
      data: { outcome: upheld ? 'UPHELD' : 'REJECTED', decidedAt: now },
    });
    await enqueueEvent(
      db,
      r.guarantee.provider.projectId,
      'dispute.resolved',
      {
        disputeId: d.id,
        guaranteeId: r.guaranteeId,
        guaranteeName: r.guarantee.name,
        epoch: r.epoch,
        outcome: upheld ? 'upheld' : 'rejected',
      },
      now,
    );
  }
}

/** Epochs due for closing: ended (plus grace), not closed, within the lookback, after registration. */
export async function dueEpochs(db: PrismaClient, g: Guarantee, now: Date): Promise<number[]> {
  const secs = termsAt(g, 0).epochSeconds;
  const last = epochOf(now.getTime() - EPOCH_GRACE_MS, secs) - 1;
  const first = Math.max(last - EPOCH_LOOKBACK + 1, epochOf(g.createdAt, secs) + 1);
  if (first > last) return [];
  const done = await db.epochResult.findMany({
    where: { guaranteeId: g.id, epoch: { gte: first, lte: last } },
    select: { epoch: true },
  });
  const closed = new Set(done.map((d) => d.epoch));
  const out: number[] = [];
  for (let e = first; e <= last; e++) if (!closed.has(e)) out.push(e);
  return out;
}

/**
 * One pass of the guarantee worker:
 * 1. read bonds, pauses and signing keys from chain;
 * 2. close ended epochs (results, payouts, Merkle roots);
 * 3. submit roots that two thirds of the monitors signed;
 * 4. after the 24-hour challenge window, finalize (or follow a dispute's outcome);
 * 5. send claims buyers asked the relayer to make;
 * 6. drop receipts and probes past the 180-day retention.
 */
export async function runGuaranteeTick(db: PrismaClient, opts: TickOptions): Promise<TickReport> {
  const now = opts.now ?? new Date();
  const log = opts.log ?? (() => undefined);
  const chain = opts.chain;
  const report: TickReport = {
    synced: 0,
    closed: 0,
    submitted: 0,
    finalized: 0,
    relayed: 0,
    pruned: 0,
  };

  const guarantees = await db.guarantee.findMany({
    where: { onchainId: { not: null }, status: { not: 'DRAFT' } },
    include: { provider: true },
  });

  for (const g of guarantees) {
    try {
      if (chain && (await syncGuarantee(db, chain, g, now))) report.synced++;
      if (g.status === 'PAUSED') continue;
      for (const epoch of await dueEpochs(db, g, now)) {
        await closeEpoch(db, g, epoch, { feesEnabled: opts.feesEnabled, now });
        report.closed++;
      }
    } catch (err) {
      log(`guarantee ${g.id}: sync/close failed`, err);
    }
  }

  // Roots with enough monitor signatures go on chain.
  const activeMonitors = await db.monitor.count({ where: { active: true } });
  const threshold = signatureThreshold(activeMonitors);
  if (chain?.writer && activeMonitors > 0) {
    const ready = await db.epochResult.findMany({
      where: { state: 'COMPUTED', merkleRoot: { not: null } },
      include: { guarantee: { select: { onchainId: true } } },
      take: 50,
    });
    const active = new Set(
      (await db.monitor.findMany({ where: { active: true }, select: { address: true } })).map(
        (m) => m.address,
      ),
    );
    for (const r of ready) {
      const sigs = Object.entries((r.monitorSigs ?? {}) as Record<string, string>)
        .filter(([addr]) => active.has(addr))
        .sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1));
      if (sigs.length < threshold || r.guarantee.onchainId === null) continue;
      try {
        const m = epochRootMessage({ onchainId: r.guarantee.onchainId }, r);
        const tx = await chain.writer.submitRoot({
          onchainId: m.guaranteeId,
          epoch: r.epoch,
          root: m.root,
          total: m.total,
          coveredVolume: m.coveredVolume,
          sigs: sigs.map(([, s]) => s as Hex),
        });
        await db.epochResult.update({
          where: { id: r.id },
          data: {
            state: 'CHALLENGE',
            rootTx: tx,
            challengeEndsAt: new Date(now.getTime() + CHALLENGE_WINDOW_MS),
          },
        });
        report.submitted++;
      } catch (err) {
        log(`epoch ${r.guaranteeId}/${String(r.epoch)}: root submission failed`, err);
      }
    }
  }

  // Challenge windows that ended: finalize, or follow the dispute.
  if (chain) {
    const open = await db.epochResult.findMany({
      where: {
        OR: [{ state: 'CHALLENGE', challengeEndsAt: { lte: now } }, { state: 'DISPUTED' }],
      },
      include: { guarantee: { include: { provider: true } } },
      take: 50,
    });
    for (const r of open) {
      const id = r.guarantee.onchainId;
      if (id === null) continue;
      try {
        let state = await chain.epochState(id, r.epoch);
        if (
          state === 'challenge' &&
          chain.writer &&
          r.challengeEndsAt &&
          r.challengeEndsAt <= now
        ) {
          await chain.writer.finalize(id, r.epoch);
          state = 'finalized';
        }
        if (state === 'disputed' && r.state !== 'DISPUTED') {
          await db.epochResult.update({ where: { id: r.id }, data: { state: 'DISPUTED' } });
        } else if (state === 'voided') {
          await db.epochResult.update({ where: { id: r.id }, data: { state: 'VOIDED' } });
          await settleDisputes(db, r, true, now);
        } else if (state === 'finalized') {
          if (r.state === 'DISPUTED') await settleDisputes(db, r, false, now);
          await finalizeLocally(db, r, now);
          report.finalized++;
        }
      } catch (err) {
        log(`epoch ${r.guaranteeId}/${String(r.epoch)}: finalize failed`, err);
      }
    }
  }

  // Claims buyers asked the relayer to send.
  if (chain?.writer) {
    const queued = await db.payout.findMany({
      where: { relay: true, claimedTx: null, expiresAt: { gt: now } },
      include: { guarantee: { select: { onchainId: true } } },
      take: 50,
    });
    for (const p of queued) {
      const id = p.guarantee.onchainId;
      if (id === null) continue;
      try {
        const done = await chain.claimed(id, p.epoch, p.buyerAddress);
        const tx = done
          ? 'claimed-elsewhere'
          : await chain.writer.claim({
              onchainId: id,
              epoch: p.epoch,
              buyer: p.buyerAddress,
              amount: p.amountMicros,
              proof: p.proof as Hex[],
            });
        await db.payout.update({ where: { id: p.id }, data: { claimedTx: tx, claimedAt: now } });
        report.relayed++;
      } catch (err) {
        log(`payout ${p.id}: relayed claim failed`, err);
      }
    }
  }

  // Retention: raw receipts and probes are kept for 180 days.
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
  const [rc, pc] = await Promise.all([
    db.receipt.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.probe.deleteMany({ where: { createdAt: { lt: cutoff } } }),
  ]);
  report.pruned = rc.count + pc.count;
  return report;
}

/** Marks an epoch final, opens its 90-day claim period and tells the buyers' projects. */
async function finalizeLocally(
  db: PrismaClient,
  r: EpochResult & { guarantee: GuaranteeWithProvider },
  now: Date,
): Promise<void> {
  const expiresAt = new Date(now.getTime() + CLAIM_PERIOD_MS);
  await db.$transaction(async (tx) => {
    await tx.epochResult.update({
      where: { id: r.id },
      data: { state: 'FINALIZED', finalizedAt: now },
    });
    await tx.payout.updateMany({
      where: { guaranteeId: r.guaranteeId, epoch: r.epoch },
      data: { expiresAt },
    });
    const payouts = await tx.payout.findMany({
      where: { guaranteeId: r.guaranteeId, epoch: r.epoch },
    });
    if (payouts.length === 0) return;
    // Buyers that are agents on this platform hear about it on their project's webhooks.
    const agents = await tx.agent.findMany({
      where: { walletAddress: { in: payouts.map((p) => p.buyerAddress), mode: 'insensitive' } },
      select: { projectId: true, id: true, walletAddress: true },
    });
    for (const a of agents) {
      const p = payouts.find((x) => x.buyerAddress === a.walletAddress?.toLowerCase());
      if (!p) continue;
      await enqueueEvent(
        tx,
        a.projectId,
        'payout.claimable',
        {
          agentId: a.id,
          buyer: p.buyerAddress,
          guaranteeId: r.guaranteeId,
          guaranteeName: r.guarantee.name,
          epoch: r.epoch,
          usd: microsToDecimal(p.amountMicros),
          expiresAt: expiresAt.toISOString(),
        },
        now,
      );
    }
  });
}

/** Links a draft to its on-chain id from the provider's GuaranteeRegistry.register transaction. */
export async function linkRegistration(
  db: PrismaClient,
  chain: BondedChain,
  guaranteeId: string,
  txHash: Hex,
): Promise<{ onchainId: bigint } | { error: string }> {
  const g = await db.guarantee.findUnique({
    where: { id: guaranteeId },
    include: { provider: true },
  });
  if (!g) return { error: 'Unknown guarantee' };
  if (g.onchainId !== null) return { onchainId: g.onchainId };
  const id = await chain.registeredIn(txHash, g.provider.ownerAddress);
  if (id === null) return { error: 'No registration by the provider wallet in that transaction' };
  const taken = await db.guarantee.findUnique({ where: { onchainId: id }, select: { id: true } });
  if (taken) return { error: 'That on-chain guarantee is already linked' };
  const [bond, signer, registered] = await Promise.all([
    chain.bondOf(id),
    chain.signerOf(id),
    chain.getTerms(id),
  ]);
  const terms = termsAt(g, 0);
  const expected = toOnchainTerms(terms, g.method, g.endpointUrl);
  const mismatch = (Object.keys(expected) as (keyof typeof expected)[]).find(
    (k) => String(expected[k]).toLowerCase() !== String(registered[k]).toLowerCase(),
  );
  if (mismatch) return { error: `The registered terms differ from this guarantee (${mismatch})` };
  await db.guarantee.update({
    where: { id: g.id },
    data: {
      onchainId: id,
      bondMicros: bond,
      signerAddress: getAddress(signer),
      status: statusFor(false, bond, parseUsd(terms.minBondUsd)),
    },
  });
  return { onchainId: id };
}

// ---------------------------------------------------------------------------------------------
// Provider actions (shared by the API and the dashboard)
// ---------------------------------------------------------------------------------------------

export interface WalletCall {
  to: string;
  data: Hex;
}

export type ProviderResult<T> = T | { error: string; status: 400 | 409 };

/**
 * Records a provider's dispute of an epoch and returns the two calls its wallet sends: approve
 * the $25 fee, then DisputeCourt.raise with the evidence hash. Only during the challenge window.
 */
export async function openDispute(
  db: PrismaClient,
  deployment: BondedDeployment,
  g: Guarantee,
  input: {
    epoch: number;
    reason: string;
    raisedBy: string;
    evidenceUrl?: string | undefined;
    /** keccak256 of the evidence bundle; computed from `evidence` when omitted. */
    evidenceHash?: Hex | undefined;
    evidence?: string | undefined;
    now?: Date;
  },
): Promise<
  ProviderResult<{
    dispute: { id: string; evidenceHash: Hex; decideBy: string };
    transactions: WalletCall[];
  }>
> {
  if (g.onchainId === null) return { error: 'Not registered on chain', status: 409 };
  const r = await db.epochResult.findUnique({
    where: { guaranteeId_epoch: { guaranteeId: g.id, epoch: input.epoch } },
  });
  const t = input.now ?? new Date();
  if (r?.state !== 'CHALLENGE' || !r.challengeEndsAt || r.challengeEndsAt <= t) {
    return { error: 'This epoch is not in its challenge window', status: 409 };
  }
  const evidenceHash = input.evidenceHash ?? keccak256(stringToHex(input.evidence ?? ''));
  const dispute = await db.dispute.create({
    data: {
      guaranteeId: g.id,
      epoch: input.epoch,
      raisedBy: input.raisedBy,
      evidenceHash,
      evidenceUrl: input.evidenceUrl ?? null,
      reason: input.reason,
      decideBy: new Date(t.getTime() + 72 * 3_600_000),
    },
  });
  const provider = await db.provider.findUnique({
    where: { id: g.providerId },
    select: { projectId: true },
  });
  if (provider) {
    await enqueueEvent(db, provider.projectId, 'dispute.raised', {
      disputeId: dispute.id,
      guaranteeId: g.id,
      guaranteeName: g.name,
      epoch: input.epoch,
      reason: input.reason.slice(0, 280),
    });
  }
  return {
    dispute: { id: dispute.id, evidenceHash, decideBy: dispute.decideBy.toISOString() },
    transactions: [
      {
        to: deployment.usdc,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [getAddress(deployment.disputeCourt), DISPUTE_FEE_MICROS],
        }),
      },
      {
        to: deployment.disputeCourt,
        data: encodeFunctionData({
          abi: disputeCourtAbi,
          functionName: 'raise',
          args: [g.onchainId, BigInt(input.epoch), evidenceHash],
        }),
      },
    ],
  };
}

/**
 * Checks a maintenance window (24 h notice, 4 h per 30-day period, no overlap) and returns the
 * GuaranteeRegistry.announceMaintenance call. It counts only once announced on chain.
 */
export async function maintenanceCall(
  db: PrismaClient,
  deployment: BondedDeployment,
  g: Guarantee,
  window: { start: number; end: number },
  now = new Date(),
): Promise<ProviderResult<{ transaction: WalletCall }>> {
  if (g.onchainId === null) return { error: 'Register the guarantee first', status: 409 };
  if (window.start % 1000 !== 0 || window.end % 1000 !== 0) {
    return { error: 'Use whole seconds', status: 400 };
  }
  const existing = await db.maintenanceWindow.findMany({ where: { guaranteeId: g.id } });
  const error = validateMaintenance(
    existing.map((x) => ({ start: x.startsAt.getTime(), end: x.endsAt.getTime() })),
    window,
    now.getTime(),
  );
  if (error) return { error, status: 400 };
  return {
    transaction: {
      to: deployment.registry,
      data: encodeFunctionData({
        abi: guaranteeRegistryAbi,
        functionName: 'announceMaintenance',
        args: [g.onchainId, BigInt(window.start / 1000), BigInt(window.end / 1000)],
      }),
    },
  };
}

/** GuaranteeRegistry.register for a draft, exactly as linkRegistration will check it. */
export function registerCall(deployment: BondedDeployment, g: Guarantee): WalletCall {
  return {
    to: deployment.registry,
    data: encodeFunctionData({
      abi: guaranteeRegistryAbi,
      functionName: 'register',
      args: [toOnchainTerms(termsAt(g, 0), g.method, g.endpointUrl), getAddress(g.signerAddress)],
    }),
  };
}

/** Approve USDC, then BondVault.deposit: adds to a registered guarantee's bond. */
export function depositCalls(
  deployment: BondedDeployment,
  onchainId: bigint,
  amountMicros: bigint,
): WalletCall[] {
  return [
    {
      to: deployment.usdc,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'approve',
        args: [getAddress(deployment.bondVault), amountMicros],
      }),
    },
    {
      to: deployment.bondVault,
      data: encodeFunctionData({
        abi: bondVaultAbi,
        functionName: 'deposit',
        args: [onchainId, amountMicros],
      }),
    },
  ];
}
