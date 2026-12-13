/**
 * Signed receipts (EIP-712). Every paid call to a bonded API produces one:
 *
 *  1. The provider signs what it served (status, format check, its own timing) when it answers.
 *  2. The buyer countersigns with its own observed times and the provider's signature.
 *
 * Receipts are the only proof a buyer needs to claim. The request hash ties a receipt to one
 * call, and the x402 settlement transaction proves it was paid and can be claimed once.
 */
import {
  hashTypedData,
  keccak256,
  recoverTypedDataAddress,
  stringToHex,
  concatHex,
  type Hex,
  type TypedDataDomain,
} from 'viem';
import { z } from 'zod';

export const RECEIPT_DOMAIN_NAME = 'BondedReceipts';
export const RECEIPT_DOMAIN_VERSION = '1';

/** Domain for both signatures: bound to the chain and the GuaranteeRegistry contract. */
export function receiptDomain(chainId: number, registry: Hex): TypedDataDomain {
  return {
    name: RECEIPT_DOMAIN_NAME,
    version: RECEIPT_DOMAIN_VERSION,
    chainId,
    verifyingContract: registry,
  };
}

export const PROVIDER_RECEIPT_TYPES = {
  ProviderReceipt: [
    { name: 'guaranteeId', type: 'uint256' },
    { name: 'requestHash', type: 'bytes32' },
    { name: 'paymentTx', type: 'bytes32' },
    { name: 'amount', type: 'uint256' },
    { name: 'status', type: 'uint16' },
    { name: 'schemaOk', type: 'bool' },
    { name: 'servedAt', type: 'uint64' },
    { name: 'serverMs', type: 'uint32' },
  ],
} as const;

export const BUYER_RECEIPT_TYPES = {
  BuyerReceipt: [
    { name: 'guaranteeId', type: 'uint256' },
    { name: 'requestHash', type: 'bytes32' },
    { name: 'paymentTx', type: 'bytes32' },
    { name: 'amount', type: 'uint256' },
    { name: 'tStart', type: 'uint64' },
    { name: 'tEnd', type: 'uint64' },
    { name: 'status', type: 'uint16' },
    { name: 'schemaOk', type: 'bool' },
    { name: 'providerSigHash', type: 'bytes32' },
  ],
} as const;

const ZERO32 = `0x${'0'.repeat(64)}` as const;

/**
 * Hash of the request, so a receipt cannot be reused for another call:
 * keccak256(keccak256("METHOD /path?query") ++ keccak256(body)).
 */
export function requestHash(
  method: string,
  pathWithQuery: string,
  body?: string | Uint8Array,
): Hex {
  const head = keccak256(stringToHex(`${method.toUpperCase()} ${pathWithQuery}`));
  const b =
    body === undefined || body.length === 0
      ? ZERO32
      : keccak256(typeof body === 'string' ? stringToHex(body) : body);
  return keccak256(concatHex([head, b]));
}

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const sig = z.string().regex(/^0x[0-9a-fA-F]{130}$/);
const uint = z.string().regex(/^\d{1,30}$/);

/** What the provider signs (sent to the buyer in the `X-Bonded-Receipt` response header). */
export const providerReceiptSchema = z
  .object({
    guaranteeId: uint,
    requestHash: hex32,
    paymentTx: hex32,
    /** Atomic USDC units (6 decimals) paid for the call. */
    amount: uint,
    status: z.number().int().min(0).max(999),
    schemaOk: z.boolean(),
    /** Unix ms when the provider sent the response. */
    servedAt: z.number().int().min(0),
    /** Time the provider spent on the request, ms. */
    serverMs: z.number().int().min(0).max(4_294_967_295),
    signature: sig,
  })
  .strict();
export type ProviderReceipt = z.output<typeof providerReceiptSchema>;

/** A full receipt as the buyer SDK uploads it to POST /v1/receipts. */
export const receiptSchema = z
  .object({
    guaranteeId: uint,
    requestHash: hex32,
    paymentTx: hex32,
    amount: uint,
    buyer: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    tStart: z.number().int().min(0),
    tEnd: z.number().int().min(0),
    status: z.number().int().min(0).max(999),
    schemaOk: z.boolean(),
    /** The provider's part, or null when the provider did not sign. */
    provider: providerReceiptSchema.nullable(),
    buyerSig: sig,
  })
  .strict()
  .refine((r) => r.tEnd >= r.tStart, { error: 'tEnd is before tStart', path: ['tEnd'] });
export type SignedReceipt = z.output<typeof receiptSchema>;

export const receiptBatchSchema = z
  .object({ receipts: z.array(receiptSchema).min(1).max(500) })
  .strict();

export function providerReceiptMessage(r: Omit<ProviderReceipt, 'signature'>) {
  return {
    guaranteeId: BigInt(r.guaranteeId),
    requestHash: r.requestHash as Hex,
    paymentTx: r.paymentTx as Hex,
    amount: BigInt(r.amount),
    status: r.status,
    schemaOk: r.schemaOk,
    servedAt: BigInt(r.servedAt),
    serverMs: r.serverMs,
  };
}

export function buyerReceiptMessage(
  r: Pick<
    SignedReceipt,
    | 'guaranteeId'
    | 'requestHash'
    | 'paymentTx'
    | 'amount'
    | 'tStart'
    | 'tEnd'
    | 'status'
    | 'schemaOk'
  >,
  providerSig: string | null,
) {
  return {
    guaranteeId: BigInt(r.guaranteeId),
    requestHash: r.requestHash as Hex,
    paymentTx: r.paymentTx as Hex,
    amount: BigInt(r.amount),
    tStart: BigInt(r.tStart),
    tEnd: BigInt(r.tEnd),
    status: r.status,
    schemaOk: r.schemaOk,
    providerSigHash: providerSig ? keccak256(providerSig as Hex) : ZERO32,
  };
}

/** EIP-712 digest of the provider's part (what its key signs). */
export function providerReceiptDigest(
  domain: TypedDataDomain,
  r: Omit<ProviderReceipt, 'signature'>,
): Hex {
  return hashTypedData({
    domain,
    types: PROVIDER_RECEIPT_TYPES,
    primaryType: 'ProviderReceipt',
    message: providerReceiptMessage(r),
  });
}

export type ReceiptCheck = { ok: true; providerSigned: boolean } | { ok: false; reason: string };

/**
 * Checks both signatures: the buyer's must recover to `buyer`; the provider's, when present,
 * must recover to the guarantee's registered signing key and agree with the buyer on the
 * call (same request, payment, amount, status and format result).
 */
export async function verifyReceipt(
  r: SignedReceipt,
  opts: { domain: TypedDataDomain; providerSigner: string },
): Promise<ReceiptCheck> {
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const providerSig = r.provider?.signature ?? null;
  let buyer: string;
  try {
    buyer = await recoverTypedDataAddress({
      domain: opts.domain,
      types: BUYER_RECEIPT_TYPES,
      primaryType: 'BuyerReceipt',
      message: buyerReceiptMessage(r, providerSig),
      signature: r.buyerSig as Hex,
    });
  } catch {
    return { ok: false, reason: 'Buyer signature is malformed' };
  }
  if (!eq(buyer, r.buyer)) return { ok: false, reason: 'Buyer signature does not match buyer' };
  if (!r.provider) return { ok: true, providerSigned: false };

  const p = r.provider;
  const same =
    p.guaranteeId === r.guaranteeId &&
    eq(p.requestHash, r.requestHash) &&
    eq(p.paymentTx, r.paymentTx) &&
    p.amount === r.amount &&
    p.status === r.status &&
    p.schemaOk === r.schemaOk;
  if (!same) return { ok: false, reason: 'Provider and buyer parts describe different calls' };
  try {
    const { signature, ...body } = p;
    const signer = await recoverTypedDataAddress({
      domain: opts.domain,
      types: PROVIDER_RECEIPT_TYPES,
      primaryType: 'ProviderReceipt',
      message: providerReceiptMessage(body),
      signature: signature as Hex,
    });
    if (!eq(signer, opts.providerSigner)) {
      return { ok: false, reason: 'Provider signature is not from the registered signing key' };
    }
  } catch {
    return { ok: false, reason: 'Provider signature is malformed' };
  }
  return { ok: true, providerSigned: true };
}

/** A call failed the promise if it errored (5xx), timed out (status 0) or broke the format. */
export function isFailedCall(status: number): boolean {
  return status === 0 || status >= 500;
}
