/**
 * Wire contracts between the SDKs and the AetherPay API, shared so both sides validate
 * the same shapes. Amounts on the wire are strings (atomic token units or USD decimals).
 */
import { z } from 'zod';
import { isCaip2 } from './chains.js';
import { policyRulesSchema } from './policy/schema.js';

const caip2 = z.string().refine(isCaip2, 'CAIP-2 network id');
const atomicAmount = z.string().regex(/^\d{1,78}$/, 'atomic amount (integer string)');
const shortText = z.string().max(500);

/** Agent → API: ask permission (and reserve budget) before signing a payment. */
export const authorizeRequestSchema = z
  .object({
    url: z.url().max(2048),
    method: z.string().max(10).default('GET'),
    scheme: z.string().min(1).max(32),
    network: caip2,
    asset: z.string().min(2).max(128),
    amount: atomicAmount,
    payTo: z.string().min(2).max(128),
    description: shortText.optional(),
    /** Same key → same authorization (safe retries). */
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();
export type AuthorizeRequest = z.input<typeof authorizeRequestSchema>;

export const authorizeResponseSchema = z.discriminatedUnion('authorized', [
  z.object({
    authorized: z.literal(true),
    authorizationId: z.string(),
    expiresAt: z.string(),
    amountUsd: z.string().optional(),
  }),
  z.object({
    authorized: z.literal(false),
    code: z.string(),
    reason: z.string(),
    /** With code APPROVAL_REQUIRED: the request a person must approve in the dashboard. */
    approvalId: z.string().optional(),
  }),
]);
export type AuthorizeResponse = z.output<typeof authorizeResponseSchema>;

/** Agent → API: outcome of an authorized payment. */
export const completeRequestSchema = z
  .object({
    status: z.enum(['settled', 'failed', 'canceled']),
    transaction: z.string().max(200).optional(),
    payer: z.string().max(128).optional(),
    errorReason: shortText.optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    latencyMs: z.number().int().min(0).max(600_000).optional(),
  })
  .strict();
export type CompleteRequest = z.input<typeof completeRequestSchema>;

export const agentMeResponseSchema = z.object({
  agent: z.object({
    id: z.string(),
    name: z.string(),
    status: z.enum(['active', 'paused']),
  }),
  projectId: z.string(),
  policies: z.array(z.object({ name: z.string(), rules: policyRulesSchema })),
  spentUsd: z.record(z.string(), z.string()),
  remainingUsd: z.string().nullable(),
});
export type AgentMeResponse = z.output<typeof agentMeResponseSchema>;

/** Seller middleware → API: what happened on a paid endpoint. Batched. */
export const sellerEventSchema = z
  .object({
    type: z.enum([
      'payment.verified',
      'payment.verify_failed',
      'payment.settled',
      'payment.failed',
    ]),
    occurredAt: z.iso.datetime(),
    resource: z.string().max(2048),
    method: z.string().max(10).optional(),
    scheme: z.string().max(32),
    network: caip2,
    asset: z.string().max(128),
    amount: atomicAmount,
    payTo: z.string().max(128),
    payer: z.string().max(128).optional(),
    transaction: z.string().max(200).optional(),
    facilitatorId: z.string().max(64).optional(),
    latencyMs: z.number().int().min(0).max(600_000).optional(),
    errorReason: shortText.optional(),
    /** Idempotency: a hash of the payment payload, so retried reports do not double count. */
    paymentId: z.string().min(8).max(128),
  })
  .strict();
export type SellerEvent = z.input<typeof sellerEventSchema>;

export const sellerEventBatchSchema = z
  .object({ events: z.array(sellerEventSchema).min(1).max(100) })
  .strict();

/** Router → API: facilitator call outcomes, for cross-customer routing stats. */
export const facilitatorObservationSchema = z
  .object({
    facilitatorId: z.string().max(64),
    operation: z.enum(['verify', 'settle', 'supported']),
    network: z.string().max(64).optional(),
    ok: z.boolean(),
    latencyMs: z.number().int().min(0).max(600_000),
    occurredAt: z.iso.datetime(),
  })
  .strict();
export type FacilitatorObservation = z.input<typeof facilitatorObservationSchema>;

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ApiError = z.output<typeof apiErrorSchema>;

/** Agent → API: a paper trade in a trade vault. */
export const orderRequestSchema = z
  .object({
    side: z.enum(['buy', 'sell']),
    symbol: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9.]{1,12}$/),
    /** USD to spend (buy) or to sell at the current price (sell). */
    amountUsd: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,6})?$/)
      .optional(),
    /** Sell the whole position. */
    all: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((o) => o.amountUsd !== undefined || (o.side === 'sell' && o.all === true), {
    error: 'Give amountUsd, or all: true for a sell',
  });
export type OrderRequestBody = z.input<typeof orderRequestSchema>;
