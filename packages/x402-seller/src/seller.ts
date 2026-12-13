/**
 * The seller side of a bonded guarantee. For every paid call it signs a receipt (EIP-712, with
 * the guarantee's signing key, not the bond owner's) and sends it in the `X-Bonded-Receipt`
 * response header. The buyer's SDK countersigns it and uploads it; receipts are what payouts
 * are computed from, so a seller that stops signing only makes one-sided receipts count once
 * monitors confirm a problem.
 */
import {
  checkResponseFormat,
  manifestGuaranteeSchema,
  PROVIDER_RECEIPT_TYPES,
  providerReceiptMessage,
  receiptDomain,
  requestHash,
  type ManifestGuarantee,
  type ProviderReceipt,
  type ResponseSchema,
} from '@aetherpay/core';
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from '@x402/core/http';
import type { Hex, LocalAccount } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const RECEIPT_HEADER = 'X-Bonded-Receipt';
/** Sent by buyer SDKs: the request hash they will countersign (used when the body is not readable). */
export const REQUEST_HASH_HEADER = 'X-Bonded-Request-Hash';
export const HEALTH_PATH = '/bonded/health';

export interface BondedSellerOptions {
  /** The guarantee's id in GuaranteeRegistry. */
  guaranteeId: string | bigint;
  /** Receipt signing key (0x…), or a viem account. Keep it apart from the bond owner's key. */
  signer: Hex | LocalAccount;
  /** GuaranteeRegistry address (the receipts' EIP-712 verifying contract). */
  registry: Hex;
  /** 84532 (Base Sepolia, default) or 8453 (Base). */
  chainId?: number;
  /** Declared response format; responses that do not match are signed with schemaOk false. */
  responseSchema?: ResponseSchema;
  /** Guarantee lookup API for the manifest block. Default https://api.privex.world. */
  apiUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** One served call, as the framework adapters describe it. */
export interface ServedCall {
  method: string;
  /** Path with query string, as the client requested it. */
  pathWithQuery: string;
  /** Raw request body when readable; otherwise the buyer's X-Bonded-Request-Hash is used. */
  body?: string | Uint8Array | null;
  requestHashHeader?: string | null;
  /** x402 headers: the settlement result and the buyer's payment. */
  paymentResponseHeader?: string | null;
  paymentSignatureHeader?: string | null;
  status: number;
  responseBody: string;
  contentType: string | null;
  /** When the request arrived, Unix ms. */
  startedAt: number;
}

export interface BondedSeller {
  readonly guaranteeId: string;
  readonly signerAddress: Hex;
  /** Signs a receipt for a call; null when the call was not paid (nothing settled). */
  receiptFor(call: ServedCall): Promise<ProviderReceipt | null>;
  /** The same, encoded for the `X-Bonded-Receipt` header. */
  receiptHeaderFor(call: ServedCall): Promise<string | null>;
  /** Body of the free `/bonded/health` endpoint monitors call every minute. */
  health(): { ok: true; guaranteeId: string; at: string };
  /** The `guarantee` block for /.well-known/x402, read from the lookup API (cached 5 minutes). */
  guaranteeBlock(): Promise<ManifestGuarantee | null>;
  /** Adds the guarantee block to an existing x402 manifest object. */
  withGuarantee<T extends object>(manifest: T): Promise<T & { guarantee?: ManifestGuarantee }>;
}

export function encodeReceiptHeader(r: ProviderReceipt): string {
  return Buffer.from(JSON.stringify(r), 'utf8').toString('base64url');
}

export function decodeReceiptHeader(value: string): unknown {
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** The settlement transaction and amount of a paid call, from the x402 headers. */
export function paymentOf(
  paymentResponseHeader: string | null | undefined,
  paymentSignatureHeader: string | null | undefined,
): { paymentTx: Hex; amount: string } | null {
  if (!paymentResponseHeader) return null;
  try {
    const settled = decodePaymentResponseHeader(paymentResponseHeader);
    if (!settled.success || !/^0x[0-9a-fA-F]{64}$/.test(settled.transaction)) return null;
    let amount = settled.amount;
    if (!amount && paymentSignatureHeader) {
      amount = decodePaymentSignatureHeader(paymentSignatureHeader).accepted.amount;
    }
    if (!amount || !/^\d{1,30}$/.test(amount)) return null;
    return { paymentTx: settled.transaction.toLowerCase() as Hex, amount };
  } catch {
    return null;
  }
}

export function createBondedSeller(opts: BondedSellerOptions): BondedSeller {
  const account = typeof opts.signer === 'string' ? privateKeyToAccount(opts.signer) : opts.signer;
  const guaranteeId = opts.guaranteeId.toString();
  if (!/^\d{1,30}$/.test(guaranteeId)) throw new Error('guaranteeId must be the on-chain id');
  const domain = receiptDomain(opts.chainId ?? 84532, opts.registry);
  const now = opts.now ?? Date.now;
  const apiUrl = (opts.apiUrl ?? 'https://api.privex.world').replace(/\/+$/, '');
  const f = opts.fetchImpl ?? fetch;
  let block: { at: number; value: ManifestGuarantee | null } | null = null;

  const receiptFor = async (call: ServedCall): Promise<ProviderReceipt | null> => {
    const paid = paymentOf(call.paymentResponseHeader, call.paymentSignatureHeader);
    if (!paid) return null;
    const readable = call.body !== undefined && call.body !== null;
    const claimed = call.requestHashHeader?.match(/^0x[0-9a-fA-F]{64}$/)
      ? call.requestHashHeader
      : null;
    const hash = readable
      ? requestHash(call.method, call.pathWithQuery, call.body ?? undefined)
      : ((claimed?.toLowerCase() as Hex | undefined) ??
        requestHash(call.method, call.pathWithQuery));
    const servedAt = now();
    const body = {
      guaranteeId,
      requestHash: hash,
      paymentTx: paid.paymentTx,
      amount: paid.amount,
      status: call.status,
      schemaOk:
        call.status >= 200 &&
        call.status < 300 &&
        checkResponseFormat(opts.responseSchema, call.responseBody, call.contentType),
      servedAt,
      serverMs: Math.max(0, Math.min(servedAt - call.startedAt, 4_294_967_295)),
    };
    const signature = await account.signTypedData({
      domain,
      types: PROVIDER_RECEIPT_TYPES,
      primaryType: 'ProviderReceipt',
      message: providerReceiptMessage(body),
    });
    return { ...body, signature };
  };

  const guaranteeBlock = async (): Promise<ManifestGuarantee | null> => {
    if (block && now() - block.at < 300_000) return block.value;
    let value: ManifestGuarantee | null = null;
    try {
      const res = await f(`${apiUrl}/v1/guarantees/${guaranteeId}`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const g = (await res.json()) as {
          id: string;
          onchainId: string | null;
          bondUsd: string;
          reliabilityUrl: string;
          terms: {
            uptimePct: string;
            p95LatencyMs: number;
            maxErrorRatePct: string;
            payoutMultiple: number;
            epochCapUsd: string;
          };
          contracts: { chainId: number; registry: string; bondVault: string } | null;
        };
        if (g.contracts) {
          const parsed = manifestGuaranteeSchema.safeParse({
            id: g.id,
            network: `eip155:${String(g.contracts.chainId)}`,
            registry: g.contracts.registry,
            bondVault: g.contracts.bondVault,
            onchainId: g.onchainId,
            bondUsd: g.bondUsd,
            promises: {
              uptimePct: g.terms.uptimePct,
              p95LatencyMs: g.terms.p95LatencyMs,
              maxErrorRatePct: g.terms.maxErrorRatePct,
              payoutMultiple: g.terms.payoutMultiple,
              epochCapUsd: g.terms.epochCapUsd,
            },
            reliabilityUrl: g.reliabilityUrl,
            lookupUrl: `${apiUrl}/v1/guarantees/${guaranteeId}`,
          });
          if (parsed.success) value = parsed.data;
        }
      }
    } catch {
      // Lookup API unreachable: serve the manifest without the block (or the last one we had).
      value = block?.value ?? null;
    }
    block = { at: now(), value };
    return value;
  };

  return {
    guaranteeId,
    signerAddress: account.address,
    receiptFor,
    async receiptHeaderFor(call) {
      const r = await receiptFor(call);
      return r ? encodeReceiptHeader(r) : null;
    },
    health: () => ({ ok: true, guaranteeId, at: new Date(now()).toISOString() }),
    guaranteeBlock,
    async withGuarantee(manifest) {
      const g = await guaranteeBlock();
      return g ? { ...manifest, guarantee: g } : manifest;
    },
  };
}
