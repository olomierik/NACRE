import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import type { EthPrice, EvmReader } from './evm.js';
import {
  checkPayment,
  isTxHash,
  nextPeriod,
  proRataRefundWei,
  weiForUsd,
  type PaymentCheck,
} from './fee.js';

/** Listing-fee settings (env, M19). `payTo` null = the fee is off. */
export interface FeeConfig {
  payTo: string | null;
  chainId: number;
  feeUsdMicros: bigint;
  periodDays: number;
  quoteMinutes: number;
  minAgeSeconds: number;
}

export interface FeeDeps {
  db: Db;
  evm: EvmReader | null;
  price: EthPrice;
  config: FeeConfig;
  log?: FastifyBaseLogger;
}

type Tx = Prisma.TransactionClient;

const toBig = (d: Prisma.Decimal | null | undefined): bigint => BigInt(d ? d.toFixed(0) : '0');
const toDec = (b: bigint): Prisma.Decimal => new Prisma.Decimal(b.toString());

/** Two requests raced on the same transaction or quote: the unique index decided. */
async function uniqueOr409<T>(op: Promise<T>): Promise<T> {
  try {
    return await op;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new AppError(
        409,
        'invalid_request_error',
        'This transaction or quote was already used.',
        {
          code: 'tx_already_used',
        },
      );
    }
    throw e;
  }
}

function feeOff(): AppError {
  return new AppError(409, 'invalid_request_error', 'The listing fee is not enabled.', {
    code: 'listing_fee_disabled',
  });
}

function chainOff(): AppError {
  return new AppError(503, 'api_error', 'Payment checks are unavailable right now. Try later.', {
    code: 'chain_unavailable',
  });
}

/** Can this listing take traffic if paid? (Listed, onboarded, active endpoint and miner.) */
async function canGoLive(tx: Tx | Db, listingId: string): Promise<boolean> {
  const l = await tx.listing.findUnique({
    where: { id: listingId },
    include: { provider: true, miner: true },
  });
  return (
    !!l &&
    l.status === 'listed' &&
    l.miner.status === 'active' &&
    l.provider.status !== 'suspended' &&
    l.provider.onboardedAt !== null
  );
}

/** Ask what to send for one period, at today's ETH/USD rate. */
export async function createQuote(deps: FeeDeps, listingId: string, now = new Date()) {
  const { config } = deps;
  if (!config.payTo) throw feeOff();
  if (!(await canGoLive(deps.db, listingId))) {
    throw new AppError(
      409,
      'invalid_request_error',
      'Pass the checks and list the endpoint before paying the listing fee.',
      { code: 'listing_not_ready' },
    );
  }
  let usdMicrosPerEth: bigint;
  try {
    usdMicrosPerEth = await deps.price();
  } catch {
    throw new AppError(503, 'api_error', 'No ETH price is available right now. Try again soon.', {
      code: 'price_unavailable',
    });
  }
  const wei = weiForUsd(config.feeUsdMicros, usdMicrosPerEth);
  return deps.db.listingFeeQuote.create({
    data: {
      listingId,
      feeUsdMicros: config.feeUsdMicros,
      usdMicrosPerEth,
      weiAmount: toDec(wei),
      payTo: config.payTo.toLowerCase(),
      chainId: config.chainId,
      expiresAt: new Date(now.getTime() + config.quoteMinutes * 60_000),
    },
  });
}

async function readChain(evm: EvmReader, hash: string) {
  const tx = await evm.transaction(hash);
  const receipt = tx?.blockHash ? await evm.receipt(hash) : null;
  const block = receipt ? await evm.blockByHash(receipt.blockHash) : null;
  return { tx, receipt, block };
}

async function check(
  deps: FeeDeps,
  quote: {
    payTo: string;
    weiAmount: Prisma.Decimal;
    chainId: number;
    createdAt: Date;
    expiresAt: Date;
  },
  hash: string,
  now: Date,
): Promise<PaymentCheck> {
  if (!deps.evm) throw chainOff();
  const { tx, receipt, block } = await readChain(deps.evm, hash);
  return checkPayment(tx, receipt, block, {
    payTo: quote.payTo,
    minWei: toBig(quote.weiAmount),
    chainId: quote.chainId,
    notBefore: quote.createdAt,
    notAfter: quote.expiresAt,
    minAgeSeconds: deps.config.minAgeSeconds,
    now,
  });
}

/**
 * Settle a payment inside a transaction: it buys the next period, unless the listing can't
 * go live any more, in which case the whole amount is owed back (founder: full refund if the
 * listing never goes live). Idempotent: only a pending payment is settled.
 */
async function settle(
  tx: Tx,
  payment: {
    id: string;
    listingId: string;
    fromAddress: string | null;
    weiAmount: Prisma.Decimal | null;
  },
  days: number,
  now: Date,
): Promise<'confirmed' | 'refunded'> {
  // Serialise settlements per listing so two payments can't buy the same period.
  await tx.$queryRaw`SELECT id FROM listings WHERE id = ${payment.listingId}::uuid FOR UPDATE`;
  const claimed = await tx.listingFeePayment.updateMany({
    where: { id: payment.id, status: 'pending' },
    data: { status: 'confirmed', confirmedAt: now },
  });
  if (claimed.count === 0) return 'confirmed';
  if (!(await canGoLive(tx, payment.listingId))) {
    await tx.listingFeeRefund.create({
      data: {
        paymentId: payment.id,
        reason: 'never_live',
        weiAmount: payment.weiAmount ?? toDec(0n),
        toAddress: payment.fromAddress ?? '',
      },
    });
    return 'refunded';
  }
  const listing = await tx.listing.findUniqueOrThrow({ where: { id: payment.listingId } });
  const period = nextPeriod(listing.paidThrough, now, days);
  await tx.listingFeePayment.update({
    where: { id: payment.id },
    data: { periodStart: period.start, periodEnd: period.end },
  });
  await tx.listing.update({ where: { id: listing.id }, data: { paidThrough: period.end } });
  return 'confirmed';
}

/** The owner pastes the hash of the transaction that paid a quote. */
export async function submitPayment(
  deps: FeeDeps,
  quoteId: string,
  minerId: string,
  txHashInput: string,
  now = new Date(),
) {
  const hash = txHashInput.trim().toLowerCase();
  if (!isTxHash(hash)) {
    throw new AppError(400, 'invalid_request_error', 'Paste the 0x… transaction hash.', {
      param: 'txHash',
      code: 'invalid_tx_hash',
    });
  }
  const quote = await deps.db.listingFeeQuote.findUnique({
    where: { id: quoteId },
    include: { listing: true, payment: true },
  });
  if (!quote || quote.listing.minerId !== minerId) {
    throw new AppError(404, 'not_found_error', 'Quote not found.', { code: 'quote_not_found' });
  }
  if (quote.payment) {
    throw new AppError(409, 'invalid_request_error', 'This quote already has a payment.', {
      code: 'quote_already_paid',
    });
  }
  if (await deps.db.listingFeePayment.findUnique({ where: { txHash: hash } })) {
    throw new AppError(409, 'invalid_request_error', 'This transaction was already used.', {
      code: 'tx_already_used',
    });
  }
  const result = await check(deps, quote, hash, now);
  if (result.kind === 'not_found') {
    throw new AppError(
      404,
      'not_found_error',
      'That transaction is not on Robinhood Chain yet. Wait for it to be included, then try again.',
      { code: 'tx_not_found' },
    );
  }
  const base = { quoteId: quote.id, listingId: quote.listingId, txHash: hash };
  if (result.kind === 'rejected') {
    await uniqueOr409(
      deps.db.listingFeePayment.create({
        data: { ...base, status: 'rejected', rejectReason: result.reason },
      }),
    );
    throw new AppError(400, 'invalid_request_error', result.reason, { code: 'payment_rejected' });
  }
  const payment = await uniqueOr409(
    deps.db.listingFeePayment.create({
      data: {
        ...base,
        fromAddress: result.from,
        weiAmount: toDec(result.valueWei),
        blockNumber: result.blockNumber,
        blockTime: result.blockTime,
      },
    }),
  );
  if (result.kind === 'settled') {
    await deps.db.$transaction((tx) => settle(tx, payment, deps.config.periodDays, now));
  }
  return deps.db.listingFeePayment.findUniqueOrThrow({
    where: { id: payment.id },
    include: { refunds: true },
  });
}

/** How long a pending payment may stay missing from the chain before it is given up. */
const DROPPED_AFTER_MS = 2 * 3_600_000;

/** Scheduler: settle pending payments once they are old enough; re-read the chain first. */
export async function settlePending(deps: FeeDeps, now = new Date()): Promise<number> {
  if (!deps.evm || !deps.config.payTo) return 0;
  const cutoff = new Date(now.getTime() - deps.config.minAgeSeconds * 1000);
  const pending = await deps.db.listingFeePayment.findMany({
    where: { status: 'pending', blockTime: { lte: cutoff } },
    include: { quote: true },
    take: 100,
  });
  let settled = 0;
  for (const p of pending) {
    try {
      const result = await check(deps, p.quote, p.txHash, now);
      if (result.kind === 'settled') {
        await deps.db.$transaction((tx) =>
          settle(
            tx,
            { ...p, fromAddress: result.from, weiAmount: toDec(result.valueWei) },
            deps.config.periodDays,
            now,
          ),
        );
        settled++;
      } else if (result.kind === 'rejected') {
        await deps.db.listingFeePayment.updateMany({
          where: { id: p.id, status: 'pending' },
          data: { status: 'rejected', rejectReason: result.reason },
        });
      } else if (
        result.kind === 'not_found' &&
        now.getTime() - p.createdAt.getTime() > DROPPED_AFTER_MS
      ) {
        await deps.db.listingFeePayment.updateMany({
          where: { id: p.id, status: 'pending' },
          data: { status: 'rejected', rejectReason: 'The transaction is no longer on chain.' },
        });
      }
    } catch (err) {
      deps.log?.warn(
        { payment: p.id, err: err instanceof Error ? err.message : 'error' },
        'fee settle failed',
      );
    }
  }
  return settled;
}

/**
 * The owner delisted at `now`: refund the unused part of every paid period, pro rata, and
 * end the paid time. Runs inside the delist transaction.
 */
export async function refundOnDelist(tx: Tx, listingId: string, now: Date): Promise<number> {
  const payments = await tx.listingFeePayment.findMany({
    where: {
      listingId,
      status: 'confirmed',
      periodEnd: { gt: now },
      refunds: { none: {} },
    },
  });
  let created = 0;
  for (const p of payments) {
    if (!p.periodStart || !p.periodEnd) continue;
    const wei = proRataRefundWei(
      toBig(p.weiAmount),
      { start: p.periodStart, end: p.periodEnd },
      now,
    );
    if (wei <= 0n || !p.fromAddress) continue;
    await tx.listingFeeRefund.create({
      data: {
        paymentId: p.id,
        reason: 'delisted',
        weiAmount: toDec(wei),
        toAddress: p.fromAddress,
      },
    });
    created++;
  }
  await tx.listing.update({ where: { id: listingId }, data: { paidThrough: now } });
  return created;
}

/**
 * An admin sent a refund from the offline fee wallet: verify the transaction pays the
 * owner's address at least the amount owed, then mark it sent.
 */
export async function recordRefundSent(
  deps: FeeDeps,
  refundId: string,
  txHashInput: string,
  adminId: string,
  now = new Date(),
) {
  const hash = txHashInput.trim().toLowerCase();
  if (!isTxHash(hash)) {
    throw new AppError(400, 'invalid_request_error', 'Paste the 0x… transaction hash.', {
      param: 'txHash',
      code: 'invalid_tx_hash',
    });
  }
  const refund = await deps.db.listingFeeRefund.findUnique({ where: { id: refundId } });
  if (!refund)
    throw new AppError(404, 'not_found_error', 'Refund not found.', { code: 'not_found' });
  if (refund.status === 'sent') {
    throw new AppError(409, 'invalid_request_error', 'This refund is already marked sent.', {
      code: 'refund_already_sent',
    });
  }
  const result = await check(
    { ...deps, config: { ...deps.config, minAgeSeconds: 0 } },
    {
      payTo: refund.toAddress,
      weiAmount: refund.weiAmount,
      chainId: deps.config.chainId,
      createdAt: refund.createdAt,
      expiresAt: new Date(now.getTime() + 3_600_000),
    },
    hash,
    now,
  );
  if (result.kind === 'not_found') {
    throw new AppError(404, 'not_found_error', 'That transaction is not on chain yet.', {
      code: 'tx_not_found',
    });
  }
  if (result.kind === 'rejected') {
    throw new AppError(400, 'invalid_request_error', result.reason, { code: 'refund_tx_rejected' });
  }
  const updated = await deps.db.listingFeeRefund.updateMany({
    where: { id: refund.id, status: 'due' },
    data: { status: 'sent', txHash: hash, sentById: adminId, sentAt: now },
  });
  if (updated.count === 0) {
    throw new AppError(409, 'invalid_request_error', 'This refund is already marked sent.', {
      code: 'refund_already_sent',
    });
  }
  return deps.db.listingFeeRefund.findUniqueOrThrow({ where: { id: refund.id } });
}

export { toBig as decimalToBigInt };
