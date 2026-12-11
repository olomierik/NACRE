/**
 * LIVE trading for trade vaults: real swaps on Uniswap v3 on Arbitrum One, signed by the
 * agent's own wallet. AetherPay never holds keys: the server checks the sealed rules,
 * builds the exact transaction, and the agent signs and sends it. The fill is recorded
 * only after the mined transaction is verified on chain (sender, router, exact calldata,
 * success, and the token transfers it actually made).
 *
 * Addresses (Arbitrum One, chain 42161), from Uniswap's deployment list
 * https://developers.uniswap.org/contracts/v3/reference/deployments/arbitrum-deployments
 * and checked on chain on 2026-12-11 (router.factory() and quoter.factory() return the
 * factory below; token symbol()/decimals() match). Native USDC per Circle:
 * https://developers.circle.com/stablecoins/usdc-contract-addresses. See docs/DECISIONS.md.
 *
 * SwapRouter02's exactInputSingle takes no deadline; the deadline is enforced by wrapping
 * it in multicall(uint256 deadline, bytes[]) (Uniswap swap-router-contracts:
 * contracts/interfaces/IV3SwapRouter.sol and contracts/base/MulticallExtended.sol).
 */
import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  fallback,
  getAddress,
  http,
  isAddress,
  parseAbi,
  type Hex,
  type PublicClient,
} from 'viem';
import { arbitrum } from 'viem/chains';

export const LIVE_CHAIN_ID = 42161;
/**
 * Uniswap v3 on Arbitrum One, from
 * https://developers.uniswap.org/contracts/v3/reference/deployments/arbitrum-deployments
 * Checked on chain 2026-12-11 (block 532447126): SwapRouter02.factory() and
 * QuoterV2.factory() return this factory; both WETH9() return the WETH below.
 */
export const UNISWAP = {
  factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
  swapRouter02: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
  quoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
} as const;

export interface LiveToken {
  address: `0x${string}`;
  decimals: number;
}

/**
 * Native (Circle-issued) USDC on Arbitrum, https://developers.circle.com/stablecoins/usdc-contract-addresses
 * symbol() "USDC", decimals() 6 on chain 2026-12-11, so token units are micro-USD.
 */
export const LIVE_USDC: LiveToken = {
  address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  decimals: 6,
};

/**
 * Markets that can trade LIVE, and the Arbitrum token each one swaps into. Checked on chain
 * 2026-12-11: each symbol() and decimals() matches, and the Uniswap factory has a USDC pool
 * for each whose QuoterV2 quote for $1000 was within a normal spread of the Chainlink price
 * (ETH, BTC at the 0.05% tier; LINK, UNI, AAVE at 0.3%).
 */
export const LIVE_TOKENS: Readonly<Record<string, LiveToken>> = {
  ETH: { address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', decimals: 18 }, // WETH
  BTC: { address: '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', decimals: 8 }, // WBTC
  LINK: { address: '0xf97f4df75117a78c1A5a0DBb814Af92458539FB4', decimals: 18 },
  UNI: { address: '0xFa7F8980b0f1E64A2062791cc3b0871572f1F7f0', decimals: 18 },
  AAVE: { address: '0xba5DdD1f9d7F570dc94a51479a000E3BCE967196', decimals: 18 },
};

export const LIVE_SYMBOLS = Object.keys(LIVE_TOKENS);
const FEE_TIERS = [100, 500, 3000, 10000] as const;
/** Pending LIVE orders must be mined before this. */
export const LIVE_DEADLINE_SEC = 300;
/** Default minimum-output protection. */
export const LIVE_SLIPPAGE_BPS = 50;
/** Refuse a swap whose pool price is this far from the Chainlink price. */
export const LIVE_MAX_DEVIATION_BPS = 200;

const ROUTER_ABI = parseAbi([
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
]);
const QUOTER_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);
const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export function isLiveSymbol(symbol: string): boolean {
  return symbol in LIVE_TOKENS;
}

export function normalizeWallet(addr: string): `0x${string}` | null {
  return isAddress(addr, { strict: false }) ? getAddress(addr) : null;
}

/** 18-decimal position units ↔ token units. */
export function toTokenUnits(qty18: bigint, decimals: number): bigint {
  return decimals <= 18
    ? qty18 / 10n ** BigInt(18 - decimals)
    : qty18 * 10n ** BigInt(decimals - 18);
}
export function fromTokenUnits(units: bigint, decimals: number): bigint {
  return decimals <= 18
    ? units * 10n ** BigInt(18 - decimals)
    : units / 10n ** BigInt(decimals - 18);
}

/** USD price with 8 decimals implied by `micros` (USDC units) for `units` of a token. */
export function impliedPriceE8(micros: bigint, units: bigint, decimals: number): bigint {
  if (units <= 0n) return 0n;
  return (micros * 100n * 10n ** BigInt(decimals)) / units;
}

export interface TxRequest {
  to: `0x${string}`;
  data: Hex;
  value: '0';
  chainId: number;
  /** What this transaction does, for people. */
  description: string;
}

export interface LiveSwapPlan {
  chainId: number;
  wallet: `0x${string}`;
  side: 'buy' | 'sell';
  symbol: string;
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  fee: number;
  amountIn: string;
  quotedOut: string;
  amountOutMin: string;
  deadline: number;
  /** Pool price implied by the quote, 8 decimals. */
  dexPriceE8: string;
  /** The swap's calldata; the confirmed transaction must carry exactly this. */
  swapData: Hex;
  /** In order: an approval (if the allowance is short), then the swap. */
  transactions: TxRequest[];
}

/** Chain access, injectable for tests. */
export interface LiveChain {
  bestQuote(
    tokenIn: `0x${string}`,
    tokenOut: `0x${string}`,
    amountIn: bigint,
  ): Promise<{ amountOut: bigint; fee: number } | null>;
  allowance(token: `0x${string}`, owner: `0x${string}`, spender: `0x${string}`): Promise<bigint>;
  balance(token: `0x${string}`, owner: `0x${string}`): Promise<bigint>;
  transaction(hash: Hex): Promise<{
    from: string;
    to: string | null;
    input: Hex;
    status: 'success' | 'reverted';
    logs: { address: string; topics: Hex[]; data: Hex }[];
  } | null>;
}

export function viemLiveChain(rpcUrls: readonly string[]): LiveChain {
  const client: PublicClient = createPublicClient({
    chain: arbitrum,
    transport: fallback(rpcUrls.map((u) => http(u, { timeout: 8_000, retryCount: 1 }))),
  });
  return {
    async bestQuote(tokenIn, tokenOut, amountIn) {
      let best: { amountOut: bigint; fee: number } | null = null;
      for (const fee of FEE_TIERS) {
        try {
          const { result } = await client.simulateContract({
            address: UNISWAP.quoterV2,
            abi: QUOTER_ABI,
            functionName: 'quoteExactInputSingle',
            args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
          });
          if (!best || result[0] > best.amountOut) best = { amountOut: result[0], fee };
        } catch {
          // No pool (or no liquidity) at this fee tier.
        }
      }
      return best;
    },
    allowance: (token, owner, spender) =>
      client.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: 'allowance',
        args: [owner, spender],
      }),
    balance: (token, owner) =>
      client.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [owner],
      }),
    async transaction(hash) {
      try {
        const [tx, receipt] = await Promise.all([
          client.getTransaction({ hash }),
          client.getTransactionReceipt({ hash }),
        ]);
        return {
          from: tx.from,
          to: tx.to,
          input: tx.input,
          status: receipt.status,
          logs: receipt.logs.map((l) => ({
            address: l.address,
            topics: l.topics as Hex[],
            data: l.data,
          })),
        };
      } catch {
        return null;
      }
    },
  };
}

/** Builds the approval (if needed) and the deadline-bound swap for one order. */
export async function planLiveSwap(
  chain: LiveChain,
  input: {
    wallet: `0x${string}`;
    side: 'buy' | 'sell';
    symbol: string;
    /** Buy: USDC to spend (micros). Sell: position units (18 dp) to sell. */
    micros?: bigint;
    qty18?: bigint;
    oraclePriceE8: bigint;
    now: Date;
    slippageBps?: number;
  },
): Promise<{ ok: true; plan: LiveSwapPlan } | { ok: false; code: string; reason: string }> {
  const token = LIVE_TOKENS[input.symbol];
  if (!token) return { ok: false, code: 'LIVE_VENUE', reason: `${input.symbol} has no live venue` };
  const buy = input.side === 'buy';
  const tokenIn = buy ? LIVE_USDC : token;
  const tokenOut = buy ? token : LIVE_USDC;
  const amountIn = buy ? (input.micros ?? 0n) : toTokenUnits(input.qty18 ?? 0n, token.decimals);
  if (amountIn <= 0n) return { ok: false, code: 'BAD_AMOUNT', reason: 'Nothing to swap' };

  const q = await chain.bestQuote(tokenIn.address, tokenOut.address, amountIn);
  if (!q || q.amountOut <= 0n) {
    return {
      ok: false,
      code: 'LIVE_VENUE',
      reason: `No Uniswap pool can fill this ${input.symbol} order now`,
    };
  }
  const dexPriceE8 = buy
    ? impliedPriceE8(amountIn, q.amountOut, token.decimals)
    : impliedPriceE8(q.amountOut, amountIn, token.decimals);
  const diff =
    dexPriceE8 > input.oraclePriceE8
      ? dexPriceE8 - input.oraclePriceE8
      : input.oraclePriceE8 - dexPriceE8;
  const devBps = input.oraclePriceE8 > 0n ? (diff * 10_000n) / input.oraclePriceE8 : 10_000n;
  if (devBps > BigInt(LIVE_MAX_DEVIATION_BPS)) {
    return {
      ok: false,
      code: 'DEX_PRICE',
      reason: `The pool price is ${(Number(devBps) / 100).toFixed(2)}% away from Chainlink (limit ${LIVE_MAX_DEVIATION_BPS / 100}%)`,
    };
  }
  const slip = BigInt(input.slippageBps ?? LIVE_SLIPPAGE_BPS);
  const amountOutMin = (q.amountOut * (10_000n - slip)) / 10_000n;
  const deadline = Math.floor(input.now.getTime() / 1000) + LIVE_DEADLINE_SEC;
  const inner = encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        fee: q.fee,
        recipient: input.wallet,
        amountIn,
        amountOutMinimum: amountOutMin,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });
  const swapData = encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: 'multicall',
    args: [BigInt(deadline), [inner]],
  });
  const transactions: TxRequest[] = [];
  const allowance = await chain.allowance(tokenIn.address, input.wallet, UNISWAP.swapRouter02);
  if (allowance < amountIn) {
    transactions.push({
      to: tokenIn.address,
      data: encodeFunctionData({
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [UNISWAP.swapRouter02, amountIn],
      }),
      value: '0',
      chainId: LIVE_CHAIN_ID,
      description: `Approve the Uniswap router to spend exactly this order's ${buy ? 'USDC' : input.symbol}`,
    });
  }
  transactions.push({
    to: UNISWAP.swapRouter02,
    data: swapData,
    value: '0',
    chainId: LIVE_CHAIN_ID,
    description: `${buy ? 'Buy' : 'Sell'} ${input.symbol} on Uniswap v3 (fee tier ${q.fee / 10_000}%), valid for ${LIVE_DEADLINE_SEC / 60} minutes`,
  });
  return {
    ok: true,
    plan: {
      chainId: LIVE_CHAIN_ID,
      wallet: input.wallet,
      side: input.side,
      symbol: input.symbol,
      tokenIn: tokenIn.address,
      tokenOut: tokenOut.address,
      fee: q.fee,
      amountIn: amountIn.toString(),
      quotedOut: q.amountOut.toString(),
      amountOutMin: amountOutMin.toString(),
      deadline,
      dexPriceE8: dexPriceE8.toString(),
      swapData,
      transactions,
    },
  };
}

export type LiveVerify =
  { ok: true; amountIn: bigint; amountOut: bigint } | { ok: false; reason: string; final: boolean };

/** Checks a mined transaction against the plan and reads what it actually swapped. */
export async function verifyLiveSwap(
  chain: LiveChain,
  plan: LiveSwapPlan,
  hash: Hex,
): Promise<LiveVerify> {
  const tx = await chain.transaction(hash);
  if (!tx) return { ok: false, reason: 'Transaction not found or not mined yet', final: false };
  if (tx.from.toLowerCase() !== plan.wallet.toLowerCase())
    return { ok: false, reason: 'The transaction was not sent by the vault wallet', final: true };
  if (tx.to?.toLowerCase() !== UNISWAP.swapRouter02.toLowerCase())
    return {
      ok: false,
      reason: 'The transaction is not a call to the Uniswap router',
      final: true,
    };
  if (tx.input.toLowerCase() !== plan.swapData.toLowerCase())
    return { ok: false, reason: 'The transaction is not the swap this order built', final: true };
  if (tx.status !== 'success')
    return { ok: false, reason: 'The swap reverted on chain', final: true };
  let amountIn = 0n;
  let amountOut = 0n;
  const wallet = plan.wallet.toLowerCase();
  for (const log of tx.logs) {
    const addr = log.address.toLowerCase();
    if (addr !== plan.tokenIn.toLowerCase() && addr !== plan.tokenOut.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({
        abi: ERC20_ABI,
        eventName: 'Transfer',
        topics: log.topics as [Hex, ...Hex[]],
        data: log.data,
      });
      if (addr === plan.tokenIn.toLowerCase() && ev.args.from.toLowerCase() === wallet)
        amountIn += ev.args.value;
      if (addr === plan.tokenOut.toLowerCase() && ev.args.to.toLowerCase() === wallet)
        amountOut += ev.args.value;
    } catch {
      // Not a Transfer event.
    }
  }
  if (amountIn <= 0n || amountOut <= 0n)
    return {
      ok: false,
      reason: 'No token transfers to or from the wallet were found',
      final: true,
    };
  return { ok: true, amountIn, amountOut };
}
