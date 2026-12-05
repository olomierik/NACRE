import { microsToUsd } from '@nacre/shared';
import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { authOf, type AuthGuards } from '../../auth/plugin.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { requireMinerMfa } from '../miners/routes.js';
import { formatEth } from './fee.js';
import {
  createQuote,
  decimalToBigInt,
  recordRefundSent,
  submitPayment,
  type FeeDeps,
} from './fee-service.js';

/**
 * Listing fee routes (M19). Miners: see the fee state of a listing, ask for a quote, submit
 * the transaction that paid it. Admins: the refund queue (refunds are sent by hand from the
 * offline fee wallet, then verified here).
 */
export interface FeeRouteDeps extends FeeDeps {
  guards: AuthGuards;
  adminPreHandler: preHandlerAsyncHookHandler[];
}

const idParams = z.object({ id: z.uuid() });
const txBody = z.object({ txHash: z.string().trim().max(80) }).strict();
const refundQuery = z.object({ status: z.enum(['due', 'sent']).default('due') });

const eth = (d: Parameters<typeof decimalToBigInt>[0]) => formatEth(decimalToBigInt(d));

function quoteView(q: {
  id: string;
  feeUsdMicros: bigint;
  usdMicrosPerEth: bigint;
  weiAmount: Parameters<typeof decimalToBigInt>[0];
  payTo: string;
  chainId: number;
  expiresAt: Date;
  createdAt: Date;
}) {
  return {
    id: q.id,
    feeUsd: microsToUsd(q.feeUsdMicros),
    usdPerEth: microsToUsd(q.usdMicrosPerEth),
    wei: decimalToBigInt(q.weiAmount).toString(),
    eth: eth(q.weiAmount),
    payTo: q.payTo,
    chainId: q.chainId,
    expiresAt: q.expiresAt,
    createdAt: q.createdAt,
  };
}

export function listingFeeRoutes(app: FastifyInstance, deps: FeeRouteDeps): void {
  const { db, config } = deps;
  const read = [deps.guards.requireUser, deps.guards.requireMfa];
  const write = [deps.guards.requireUser, requireMinerMfa];

  async function ownListing(req: FastifyRequest) {
    const { id } = idParams.parse(req.params);
    const miner = await db.miner.findUnique({ where: { userId: authOf(req).userId } });
    const listing = await db.listing.findUnique({ where: { providerId: id } });
    if (!miner || !listing || listing.minerId !== miner.id) {
      throw new AppError(404, 'not_found_error', 'This endpoint is not listed.', {
        code: 'listing_not_found',
      });
    }
    return { miner, listing };
  }

  /** Fee state for one listing (by endpoint id): settings, paid time, open quote, history. */
  app.get('/api/miner/endpoints/:id/listing/fee', { preHandler: read }, async (req) => {
    const { listing } = await ownListing(req);
    const [quote, payments] = await Promise.all([
      db.listingFeeQuote.findFirst({
        where: { listingId: listing.id, payment: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      }),
      db.listingFeePayment.findMany({
        where: { listingId: listing.id },
        include: { refunds: true },
        orderBy: { createdAt: 'desc' },
        take: 24,
      }),
    ]);
    return {
      data: {
        enabled: config.payTo !== null,
        feeUsd: microsToUsd(config.feeUsdMicros),
        periodDays: config.periodDays,
        chainId: config.chainId,
        payTo: config.payTo?.toLowerCase() ?? null,
        paidThrough: listing.paidThrough,
        openQuote: quote ? quoteView(quote) : null,
        payments: payments.map((p) => ({
          id: p.id,
          txHash: p.txHash,
          status: p.status,
          rejectReason: p.rejectReason,
          eth: p.weiAmount ? eth(p.weiAmount) : null,
          periodStart: p.periodStart,
          periodEnd: p.periodEnd,
          createdAt: p.createdAt,
          refund: p.refunds[0]
            ? {
                reason: p.refunds[0].reason,
                eth: eth(p.refunds[0].weiAmount),
                status: p.refunds[0].status,
                txHash: p.refunds[0].txHash,
              }
            : null,
        })),
      },
    };
  });

  app.post('/api/miner/endpoints/:id/listing/fee-quote', { preHandler: write }, async (req) => {
    const { listing } = await ownListing(req);
    const quote = await createQuote(deps, listing.id);
    await audit(db, req, {
      action: 'listing_fee.quoted',
      target: quote.id,
      meta: { listingId: listing.id, wei: decimalToBigInt(quote.weiAmount).toString() },
    });
    return { quote: quoteView(quote) };
  });

  app.post('/api/miner/listing-fee-quotes/:id/payment', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { txHash } = txBody.parse(req.body);
    const miner = await db.miner.findUnique({ where: { userId: authOf(req).userId } });
    if (!miner) {
      throw new AppError(404, 'not_found_error', 'Quote not found.', { code: 'quote_not_found' });
    }
    const payment = await submitPayment(deps, id, miner.id, txHash);
    await audit(db, req, {
      action: 'listing_fee.payment_submitted',
      target: payment.id,
      meta: { quoteId: id, txHash: payment.txHash, status: payment.status },
    });
    return {
      payment: {
        id: payment.id,
        status: payment.status,
        txHash: payment.txHash,
        periodStart: payment.periodStart,
        periodEnd: payment.periodEnd,
        refund: payment.refunds[0]
          ? { reason: payment.refunds[0].reason, eth: eth(payment.refunds[0].weiAmount) }
          : null,
      },
    };
  });

  const admin = { preHandler: deps.adminPreHandler };

  app.get('/api/admin/listing-fee/refunds', admin, async (req) => {
    const { status } = refundQuery.parse(req.query);
    const rows = await db.listingFeeRefund.findMany({
      where: { status },
      include: { payment: { include: { listing: { include: { miner: true } } } } },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return {
      data: rows.map((r) => ({
        id: r.id,
        reason: r.reason,
        status: r.status,
        wei: decimalToBigInt(r.weiAmount).toString(),
        eth: eth(r.weiAmount),
        toAddress: r.toAddress,
        txHash: r.txHash,
        createdAt: r.createdAt,
        sentAt: r.sentAt,
        payment: {
          txHash: r.payment.txHash,
          eth: r.payment.weiAmount ? eth(r.payment.weiAmount) : null,
        },
        miner: { id: r.payment.listing.miner.id, displayName: r.payment.listing.miner.displayName },
      })),
      chainId: config.chainId,
    };
  });

  app.post('/api/admin/listing-fee/refunds/:id/sent', admin, async (req) => {
    const { id } = idParams.parse(req.params);
    const { txHash } = txBody.parse(req.body);
    const refund = await recordRefundSent(deps, id, txHash, authOf(req).userId);
    await audit(db, req, {
      action: 'listing_fee.refund_sent',
      target: refund.id,
      meta: { txHash: refund.txHash, wei: decimalToBigInt(refund.weiAmount).toString() },
    });
    return { refund: { id: refund.id, status: refund.status, txHash: refund.txHash } };
  });
}
