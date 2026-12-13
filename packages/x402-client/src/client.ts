/**
 * The buyer side of a bonded guarantee. Wraps any x402-paying fetch (the Privex agent's
 * `agent.fetch`, `wrapFetchWithPayment` from @x402/fetch, …): for each paid call to a bonded
 * API it countersigns the seller's receipt with the buyer wallet, or makes a one-sided receipt
 * when the seller did not sign, and uploads receipts in batches. Receipts are what payouts are
 * paid from; the USDC always goes back to the wallet that paid.
 */
import {
  BUYER_RECEIPT_TYPES,
  buyerReceiptMessage,
  providerReceiptSchema,
  receiptDomain,
  requestHash,
  type ProviderReceipt,
  type SignedReceipt,
} from '@aetherpay/core';
import { decodePaymentResponseHeader } from '@x402/core/http';
import type { Hex, LocalAccount } from 'viem';

export const RECEIPT_HEADER = 'X-Bonded-Receipt';
export const REQUEST_HASH_HEADER = 'X-Bonded-Request-Hash';

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface BondedClientOptions {
  /** The wallet that pays (it signs receipts; payouts go back to it). */
  account: Pick<LocalAccount, 'address' | 'signTypedData'>;
  /** A fetch that pays x402 challenges. */
  fetch: FetchLike;
  /** Guarantee API. Default https://api.privex.world. */
  apiUrl?: string;
  /** Plain fetch for the guarantee API (default: global fetch). */
  apiFetch?: typeof fetch;
  /** Upload when this many receipts are queued (default 50) or every flushIntervalMs. */
  batchSize?: number;
  flushIntervalMs?: number;
  onError?: (err: unknown) => void;
  now?: () => number;
}

/** A guarantee as GET /v1/guarantees returns it (the parts the client reads). */
export interface GuaranteeInfo {
  id: string;
  onchainId: string | null;
  name: string;
  endpointUrl: string;
  method: string;
  status: string;
  bonded: boolean;
  bondUsd: string;
  terms: {
    uptimePct: string;
    p95LatencyMs: number;
    maxErrorRatePct: string;
    payoutMultiple: number;
    epochCapUsd: string;
    epochSeconds: number;
  };
  score30d: { uptimePct: string | null; breachedEpochs: number; epochs: number } | null;
  reliabilityUrl: string;
}

interface Lookup {
  guarantee: GuaranteeInfo | null;
  contracts: { chainId: number; registry: Hex } | null;
  at: number;
}

export interface UploadResult {
  accepted: number;
  rejected: { index: number; reason: string }[];
}

export interface BondedClient {
  /** Same as the wrapped fetch, plus receipts for paid calls to bonded APIs. */
  fetch: FetchLike;
  /** The guarantee behind an endpoint URL, or null (cached 5 minutes). */
  checkGuarantee(url: string): Promise<GuaranteeInfo | null>;
  /** Uploads queued receipts now. */
  flush(): Promise<UploadResult>;
  /** Receipts waiting for upload. */
  pending(): number;
  /** Flushes and stops the timer. */
  close(): Promise<void>;
}

function pathWithQuery(url: URL): string {
  return url.pathname + url.search;
}

function endpointKey(url: URL): string {
  const u = new URL(url.toString());
  u.hash = '';
  return u.toString();
}

export function createBondedClient(opts: BondedClientOptions): BondedClient {
  const apiUrl = (opts.apiUrl ?? 'https://api.privex.world').replace(/\/+$/, '');
  const apiFetch = opts.apiFetch ?? fetch;
  const now = opts.now ?? Date.now;
  const batchSize = opts.batchSize ?? 50;
  const onError = opts.onError ?? (() => undefined);
  const buyer = opts.account.address;
  const queue: SignedReceipt[] = [];
  const lookups = new Map<string, Lookup>();
  let flushing: Promise<UploadResult> | null = null;

  const lookup = async (url: string): Promise<Lookup> => {
    const key = endpointKey(new URL(url));
    const hit = lookups.get(key);
    if (hit && now() - hit.at < 300_000) return hit;
    const res = await apiFetch(`${apiUrl}/v1/guarantees?url=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`Guarantee lookup failed (${String(res.status)})`);
    const body = (await res.json()) as {
      guarantees: GuaranteeInfo[];
      contracts: { chainId: number; registry: Hex } | null;
    };
    const out: Lookup = {
      guarantee: body.guarantees[0] ?? null,
      contracts: body.contracts,
      at: now(),
    };
    if (lookups.size > 1000) lookups.clear();
    lookups.set(key, out);
    return out;
  };

  const flush = async (): Promise<UploadResult> => {
    if (flushing) await flushing;
    if (queue.length === 0) return { accepted: 0, rejected: [] };
    const batch = queue.splice(0, 500);
    flushing = (async () => {
      try {
        const res = await apiFetch(`${apiUrl}/v1/receipts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ receipts: batch }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 429 || res.status >= 500) {
          // Try again later; receipts stay valid until their epoch closes.
          queue.unshift(...batch);
          throw new Error(`Receipt upload failed (${String(res.status)})`);
        }
        const r = (await res.json()) as UploadResult & { error?: { message: string } };
        if (!res.ok)
          throw new Error(r.error?.message ?? `Receipt upload refused (${String(res.status)})`);
        return { accepted: r.accepted, rejected: r.rejected };
      } finally {
        flushing = null;
      }
    })();
    return flushing;
  };

  const timer = setInterval(() => {
    flush().catch(onError);
  }, opts.flushIntervalMs ?? 10_000);
  timer.unref();

  const record = async (
    url: URL,
    method: string,
    hash: Hex,
    res: Response,
    tStart: number,
    tEnd: number,
  ): Promise<void> => {
    const paymentHeader =
      res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
    if (!paymentHeader) return; // nothing was paid
    const settled = decodePaymentResponseHeader(paymentHeader);
    if (!settled.success || !/^0x[0-9a-fA-F]{64}$/.test(settled.transaction)) return;
    if (settled.payer && settled.payer.toLowerCase() !== buyer.toLowerCase()) return;
    const paymentTx = settled.transaction.toLowerCase();

    let provider: ProviderReceipt | null = null;
    const raw = res.headers.get(RECEIPT_HEADER);
    if (raw) {
      try {
        const parsed = providerReceiptSchema.safeParse(
          JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')),
        );
        // Only countersign what describes this call; anything else becomes one-sided.
        if (
          parsed.success &&
          parsed.data.paymentTx.toLowerCase() === paymentTx &&
          parsed.data.requestHash.toLowerCase() === hash.toLowerCase() &&
          parsed.data.status === res.status
        ) {
          provider = parsed.data;
        }
      } catch {
        provider = null;
      }
    }

    const info = await lookup(url.toString());
    if (!info.contracts) return; // the API has no contracts configured
    const guaranteeId = provider?.guaranteeId ?? info.guarantee?.onchainId ?? null;
    if (!guaranteeId) return; // not a bonded API
    const amount = provider?.amount ?? settled.amount;
    if (!amount) {
      onError(new Error(`Unknown amount for ${paymentTx}: no seller receipt or settled amount`));
      return;
    }
    const base = {
      guaranteeId,
      requestHash: hash,
      paymentTx,
      amount,
      tStart,
      tEnd,
      status: provider?.status ?? res.status,
      schemaOk: provider?.schemaOk ?? (res.status >= 200 && res.status < 300),
    };
    const buyerSig = await opts.account.signTypedData({
      domain: receiptDomain(info.contracts.chainId, info.contracts.registry),
      types: BUYER_RECEIPT_TYPES,
      primaryType: 'BuyerReceipt',
      message: buyerReceiptMessage(base, provider?.signature ?? null),
    });
    queue.push({ ...base, buyer, provider, buyerSig });
    if (queue.length >= batchSize) flush().catch(onError);
  };

  const wrapped: FetchLike = async (input, init) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const hash = requestHash(method, pathWithQuery(url), body);
    const headers = new Headers(init?.headers ?? req?.headers);
    headers.set(REQUEST_HASH_HEADER, hash);
    const tStart = now();
    const res = await opts.fetch(input, { ...init, headers });
    const tEnd = now();
    try {
      await record(url, method, hash, res, tStart, tEnd);
    } catch (err) {
      onError(err);
    }
    return res;
  };

  return {
    fetch: wrapped,
    async checkGuarantee(url) {
      return (await lookup(url)).guarantee;
    },
    flush,
    pending: () => queue.length,
    async close() {
      clearInterval(timer);
      await flush();
    },
  };
}
