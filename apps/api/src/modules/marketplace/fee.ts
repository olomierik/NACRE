/**
 * Listing fee arithmetic and payment checks (M19). Pure functions: no I/O, no clock reads.
 *
 * Robinhood Chain facts (official docs, read 2026-12-04):
 * - Arbitrum Nitro layer 2, ETH is the native gas token, mainnet chain id 4663 (testnet
 *   46630): https://docs.robinhood.com/chain/connecting
 * - Finality: soft confirmation sub-second (reorderable by the sequencer until posted),
 *   posted to Ethereum within minutes, Ethereum finality ~13 minutes after posting; "wait
 *   until the transaction is posted to Ethereum, or for full Ethereum finality, before
 *   treating it as settled": https://docs.robinhood.com/chain/transaction-finality
 *   No confirmation count is given, so we settle by age (LISTING_FEE_MIN_AGE_SECONDS,
 *   default 20 minutes) and re-read the receipt and block hash at that point.
 */

export const WEI_PER_ETH = 10n ** 18n;

/** Wei to send for `feeUsdMicros` at `usdMicrosPerEth`, rounded up so it always covers it. */
export function weiForUsd(feeUsdMicros: bigint, usdMicrosPerEth: bigint): bigint {
  if (feeUsdMicros <= 0n || usdMicrosPerEth <= 0n) throw new RangeError('amounts must be > 0');
  return (feeUsdMicros * WEI_PER_ETH + usdMicrosPerEth - 1n) / usdMicrosPerEth;
}

/** 3_140_000_000_000_000n → "0.00314". Exact, shortest form. */
export function formatEth(wei: bigint): string {
  const neg = wei < 0n;
  const abs = neg ? -wei : wei;
  const frac = (abs % WEI_PER_ETH).toString().padStart(18, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${(abs / WEI_PER_ETH).toString()}${frac ? `.${frac}` : ''}`;
}

/**
 * Parse a decimal USD price string from an exchange ("1578.935") into integer micro-dollars,
 * truncating beyond 6 decimals. Null for anything that isn't a positive decimal.
 */
export function usdStringToMicros(input: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(input.trim());
  if (!m) return null;
  const micros = BigInt(m[1] ?? '0') * 1_000_000n + BigInt((m[2] ?? '').slice(0, 6).padEnd(6, '0'));
  return micros > 0n ? micros : null;
}

export const isAddress = (s: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(s);
export const isTxHash = (s: string): boolean => /^0x[0-9a-fA-F]{64}$/.test(s);

/** The parts of eth_getTransactionByHash / eth_getTransactionReceipt / a block we check. */
export interface ChainTx {
  hash: string;
  from: string;
  to: string | null;
  /** Hex quantity, as JSON-RPC returns it. */
  value: string;
  /** Hex chain id (EIP-155); legacy unprotected transactions may omit it. */
  chainId?: string | null;
  blockHash: string | null;
  blockNumber: string | null;
}
export interface ChainReceipt {
  status: string;
  blockHash: string;
  blockNumber: string;
}
export interface ChainBlock {
  hash: string;
  number: string;
  timestamp: string;
}

export interface PaymentExpectation {
  payTo: string;
  minWei: bigint;
  chainId: number;
  /** The payment must be mined between the quote's creation and its expiry. */
  notBefore: Date;
  notAfter: Date;
  /** Settled once the block is at least this old. */
  minAgeSeconds: number;
  now: Date;
}

export type PaymentCheck =
  | { kind: 'not_found' }
  | { kind: 'rejected'; reason: string }
  | {
      kind: 'pending' | 'settled';
      from: string;
      valueWei: bigint;
      blockNumber: bigint;
      blockTime: Date;
    };

const hexToBig = (h: string): bigint => BigInt(h);

/**
 * Decide what a transaction means for a quote. `receipt`/`block` are null while it is not
 * mined. A mined transaction that pays the wrong address, too little, on another chain,
 * outside the quote window, or that failed, is rejected for good.
 */
export function checkPayment(
  tx: ChainTx | null,
  receipt: ChainReceipt | null,
  block: ChainBlock | null,
  e: PaymentExpectation,
): PaymentCheck {
  if (!tx) return { kind: 'not_found' };
  if (tx.chainId != null && hexToBig(tx.chainId) !== BigInt(e.chainId)) {
    return { kind: 'rejected', reason: 'The transaction is for a different chain.' };
  }
  if (!tx.to || tx.to.toLowerCase() !== e.payTo.toLowerCase()) {
    return { kind: 'rejected', reason: 'The transaction does not pay the listing-fee address.' };
  }
  const valueWei = hexToBig(tx.value);
  if (valueWei < e.minWei) {
    return { kind: 'rejected', reason: 'The transaction sends less than the quoted amount.' };
  }
  if (!receipt || !block || !tx.blockHash) return { kind: 'not_found' };
  if (receipt.blockHash.toLowerCase() !== block.hash.toLowerCase()) return { kind: 'not_found' };
  if (hexToBig(receipt.status) !== 1n) {
    return { kind: 'rejected', reason: 'The transaction failed on chain.' };
  }
  const blockTime = new Date(Number(hexToBig(block.timestamp)) * 1000);
  // A little slack for clock differences between us and the sequencer.
  const slackMs = 60_000;
  if (blockTime.getTime() < e.notBefore.getTime() - slackMs) {
    return { kind: 'rejected', reason: 'The transaction is older than the quote.' };
  }
  if (blockTime.getTime() > e.notAfter.getTime() + slackMs) {
    return { kind: 'rejected', reason: 'The transaction was mined after the quote expired.' };
  }
  const old = e.now.getTime() - blockTime.getTime() >= e.minAgeSeconds * 1000;
  return {
    kind: old ? 'settled' : 'pending',
    from: tx.from.toLowerCase(),
    valueWei,
    blockNumber: hexToBig(block.number),
    blockTime,
  };
}

/**
 * The period a newly settled payment buys: it starts when the listing's current paid time
 * runs out (or now, if it already has), and lasts `days`.
 */
export function nextPeriod(
  paidThrough: Date | null,
  now: Date,
  days: number,
): { start: Date; end: Date } {
  const start = paidThrough && paidThrough > now ? paidThrough : now;
  return { start, end: new Date(start.getTime() + days * 86_400_000) };
}

/**
 * Pro rata refund for a payment when the owner delists at `now`: the unused share of its
 * period, rounded down to the wei. A period that hasn't started is refunded in full; one
 * that has ended, not at all.
 */
export function proRataRefundWei(
  paidWei: bigint,
  period: { start: Date; end: Date },
  now: Date,
): bigint {
  const total = BigInt(period.end.getTime() - period.start.getTime());
  if (total <= 0n || paidWei <= 0n) return 0n;
  const unused = BigInt(Math.min(Math.max(period.end.getTime() - now.getTime(), 0), Number(total)));
  return (paidWei * unused) / total;
}
