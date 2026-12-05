import { z } from 'zod';

/**
 * The payout batch the API signs and the payout signer pays (M12). The signer receives the
 * exact JSON text plus an Ed25519 signature over its UTF-8 bytes, verifies the signature
 * with the API's public key, and only then parses it with this schema.
 */
export const PAYOUT_BATCH_KIND = 'nacre-payout-batch';

const grains = z.string().regex(/^[1-9]\d{0,17}$/, 'grains must be a positive integer string');

export const payoutBatchPayloadSchema = z
  .object({
    v: z.literal(1),
    kind: z.literal(PAYOUT_BATCH_KIND),
    batchId: z.uuid(),
    network: z.enum(['mainnet', 'testnet', 'testnet2', 'regtest']),
    approvedAt: z.iso.datetime(),
    /** The signer refuses a batch after this time (a stale approval is not paid). */
    expiresAt: z.iso.datetime(),
    /** USD micro-dollars per 1 PRL (for the record; the amounts below are final). */
    usdMicrosPerPrl: grains,
    payouts: z
      .array(z.object({ id: z.uuid(), address: z.string().min(1).max(120), grains }).strict())
      .min(1)
      .max(500),
    totalGrains: grains,
  })
  .strict();

export type PayoutBatchPayload = z.infer<typeof payoutBatchPayloadSchema>;

/** What the signer sends back: the signed transaction, or why it refused to sign. */
export const signerReportSchema = z.discriminatedUnion('outcome', [
  z
    .object({
      outcome: z.literal('signed'),
      txid: z.string().regex(/^[0-9a-f]{64}$/),
      rawTxHex: z
        .string()
        .max(800_000)
        .regex(/^(?:[0-9a-f]{2})+$/),
      feeGrains: z.string().regex(/^\d{1,18}$/),
    })
    .strict(),
  z
    .object({
      outcome: z.literal('refused'),
      code: z.string().max(64),
      message: z.string().max(500),
    })
    .strict(),
]);

export type SignerReport = z.infer<typeof signerReportSchema>;
