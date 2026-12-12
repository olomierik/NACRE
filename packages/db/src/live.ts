/**
 * LIVE trading for trade vaults: real swaps on Uniswap v3, signed by the agent's own wallet.
 * Two venues: Arbitrum One (crypto, priced in USDC) and Robinhood Chain (stock tokens, priced
 * in USDG). AetherPay never holds keys: the server checks the sealed rules,
 * builds the exact transaction, and the agent signs and sends it. The fill is recorded
 * only after the mined transaction is verified on chain (sender, router, exact calldata,
 * success, and the token transfers it actually made).
 *
 * Addresses (Arbitrum One, chain 42161), from Uniswap's deployment list
 * https://developers.uniswap.org/contracts/v3/reference/deployments/arbitrum-deployments
 * and checked on chain on 2026-12-11 (router.factory() and quoter.factory() return the
 * factory below; token symbol()/decimals() match). Native USDC per Circle:
 * https://developers.circle.com/stablecoins/usdc-contract-addresses. See docs/vaults.md.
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
  formatUnits,
  getAddress,
  http,
  isAddress,
  parseAbi,
  type Hex,
  type PublicClient,
} from 'viem';
import { BRAND, MARKET_SEEDS } from '@aetherpay/core';
import { aetherVaultAbi, aetherVaultBytecode } from '@aetherpay/contracts';
import { arbitrum, robinhood } from 'viem/chains';

/** The original LIVE venue (Arbitrum One); stock tokens trade on ROBINHOOD_LIVE_CHAIN_ID. */
export const LIVE_CHAIN_ID = 42161;
export const ROBINHOOD_LIVE_CHAIN_ID = 4663;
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

/**
 * Uniswap v3 on Robinhood Chain (4663), from
 * https://developers.uniswap.org/docs/protocols/v3/deployments/v3-robinhood-chain-deployments
 * Checked on chain 2026-12-12 (block 136014272): SwapRouter02.factory() and QuoterV2.factory()
 * return this factory, and SwapRouter02.WETH9() is Robinhood's WETH
 * (0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73, https://docs.robinhood.com/chain/contracts).
 */
export const UNISWAP_ROBINHOOD = {
  factory: '0x1f7d7550B1b028f7571E69A784071F0205FD2EfA',
  swapRouter02: '0xCaf681a66D020601342297493863E78C959E5cb2',
  quoterV2: '0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7',
} as const;

export interface LiveToken {
  address: `0x${string}`;
  decimals: number;
  /** Chain the token trades on. Default Arbitrum One. */
  chainId?: number;
}

/**
 * Native (Circle-issued) USDC on Arbitrum, https://developers.circle.com/stablecoins/usdc-contract-addresses
 * symbol() "USDC", decimals() 6 on chain 2026-12-11, so token units are micro-USD.
 */
export const LIVE_USDC: LiveToken = {
  address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  decimals: 6,
  chainId: LIVE_CHAIN_ID,
};

/**
 * Global Dollar (USDG) on Robinhood Chain, listed at https://docs.robinhood.com/chain/contracts.
 * symbol() "USDG", decimals() 6 on chain 2026-12-12; the stock-token pools quote against it.
 * Treated as $1 like USDC, so token units are micro-USD.
 */
export const LIVE_USDG: LiveToken = {
  address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
  decimals: 6,
  chainId: ROBINHOOD_LIVE_CHAIN_ID,
};

/** A chain LIVE swaps run on: its Uniswap v3 contracts and the dollar token it trades against. */
export interface LiveVenue {
  chainId: number;
  name: string;
  router: `0x${string}`;
  quoter: `0x${string}`;
  cash: LiveToken;
  cashSymbol: string;
  explorer: string;
}

export const LIVE_VENUES: Readonly<Record<number, LiveVenue>> = {
  [LIVE_CHAIN_ID]: {
    chainId: LIVE_CHAIN_ID,
    name: 'Arbitrum',
    router: UNISWAP.swapRouter02,
    quoter: UNISWAP.quoterV2,
    cash: LIVE_USDC,
    cashSymbol: 'USDC',
    explorer: 'https://arbiscan.io',
  },
  [ROBINHOOD_LIVE_CHAIN_ID]: {
    chainId: ROBINHOOD_LIVE_CHAIN_ID,
    name: 'Robinhood Chain',
    router: UNISWAP_ROBINHOOD.swapRouter02,
    quoter: UNISWAP_ROBINHOOD.quoterV2,
    cash: LIVE_USDG,
    cashSymbol: 'USDG',
    explorer: 'https://robinhoodchain.blockscout.com',
  },
};

/**
 * Stock tokens that can trade LIVE. Token addresses come from the market list (Robinhood's
 * registry, see @aetherpay/core markets). Checked on chain 2026-12-12: each has a Uniswap v3
 * USDG pool on Robinhood Chain whose QuoterV2 quote for $1000 was within 0.6% of the
 * Chainlink price (COIN 1.9%); other stocks had no usable pool and stay PAPER.
 */
export const LIVE_STOCK_SYMBOLS = [
  'TSLA',
  'NVDA',
  'AAPL',
  'MSFT',
  'GOOGL',
  'AMZN',
  'META',
  'PLTR',
  'COIN',
] as const;

const stockTokens: Record<string, LiveToken> = {};
for (const s of LIVE_STOCK_SYMBOLS) {
  const m = MARKET_SEEDS.find((x) => x.symbol === s);
  // Robinhood stock tokens have 18 decimals (decimals() read on chain 2026-12-12).
  if (m?.token)
    stockTokens[s] = {
      address: m.token as `0x${string}`,
      decimals: 18,
      chainId: ROBINHOOD_LIVE_CHAIN_ID,
    };
}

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
  ...stockTokens,
};

/**
 * Chainlink feeds an on-chain vault (AetherVault) checks prices against. They must be on the
 * vault's own chain. Arbitrum One: the standard proxies from Chainlink's feed directory
 * (https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-arbitrum-1.json, paths
 * eth-usd, btc-usd, link-usd, uni-usd, aave-usd; read 2026-12-12). Stocks: the Robinhood Chain
 * feeds from the market list.
 */
export const VAULT_FEEDS: Readonly<Record<string, `0x${string}`>> = (() => {
  const out: Record<string, `0x${string}`> = {
    ETH: '0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612',
    BTC: '0x6ce185860a4963106506C203335A2910413708e9',
    LINK: '0x86E53CF1B870786351Da77A57575e79CB55812CB',
    UNI: '0x9C917083fDb403ab5ADbEC26Ee294f6EcAda2720',
    AAVE: '0xaD1d5344AaDE45F43E596773Bcc4c423EAbdD034',
  };
  for (const s of LIVE_STOCK_SYMBOLS) {
    const m = MARKET_SEEDS.find((x) => x.symbol === s);
    if (m) out[s] = m.feed as `0x${string}`;
  }
  return out;
})();

/** The venue a LIVE market trades on. */
export function venueFor(symbol: string): LiveVenue | null {
  const t = LIVE_TOKENS[symbol];
  return t ? (LIVE_VENUES[t.chainId ?? LIVE_CHAIN_ID] ?? null) : null;
}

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
  /** Set when the swap runs through the vault's AetherVault (which holds the funds). */
  contract?: `0x${string}`;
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
    chainId: number,
    tokenIn: `0x${string}`,
    tokenOut: `0x${string}`,
    amountIn: bigint,
  ): Promise<{ amountOut: bigint; fee: number } | null>;
  allowance(
    chainId: number,
    token: `0x${string}`,
    owner: `0x${string}`,
    spender: `0x${string}`,
  ): Promise<bigint>;
  balance(chainId: number, token: `0x${string}`, owner: `0x${string}`): Promise<bigint>;
  transaction(
    chainId: number,
    hash: Hex,
  ): Promise<{
    from: string;
    to: string | null;
    input: Hex;
    status: 'success' | 'reverted';
    logs: { address: string; topics: Hex[]; data: Hex }[];
    /** Set when the transaction created a contract. */
    contractAddress?: string | null;
  } | null>;
  /** An AetherVault's current settings (null if it does not answer like one). */
  readVault(chainId: number, address: `0x${string}`): Promise<VaultContractState | null>;
}

export interface VaultContractState {
  owner: `0x${string}`;
  agent: `0x${string}`;
  router: `0x${string}`;
  quote: `0x${string}`;
  paused: boolean;
}

/** Viem access to every LIVE venue; `rpcUrls` gives each chain's endpoints in order. */
export function viemLiveChain(rpcUrls: (chainId: number) => readonly string[]): LiveChain {
  const clients = new Map<number, PublicClient>();
  const clientFor = (chainId: number): PublicClient => {
    let c = clients.get(chainId);
    if (!c) {
      const chain = chainId === ROBINHOOD_LIVE_CHAIN_ID ? robinhood : arbitrum;
      if (chain.id !== chainId) throw new Error(`No LIVE venue on chain ${String(chainId)}`);
      c = createPublicClient({
        chain,
        transport: fallback(
          rpcUrls(chainId).map((u) => http(u, { timeout: 8_000, retryCount: 1 })),
        ),
      });
      clients.set(chainId, c);
    }
    return c;
  };
  return {
    async bestQuote(chainId, tokenIn, tokenOut, amountIn) {
      const venue = LIVE_VENUES[chainId];
      if (!venue) return null;
      const client = clientFor(chainId);
      let best: { amountOut: bigint; fee: number } | null = null;
      for (const fee of FEE_TIERS) {
        try {
          const { result } = await client.simulateContract({
            address: venue.quoter,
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
    allowance: (chainId, token, owner, spender) =>
      clientFor(chainId).readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: 'allowance',
        args: [owner, spender],
      }),
    balance: (chainId, token, owner) =>
      clientFor(chainId).readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [owner],
      }),
    async transaction(chainId, hash) {
      try {
        const client = clientFor(chainId);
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
          contractAddress: receipt.contractAddress ?? null,
        };
      } catch {
        return null;
      }
    },
    async readVault(chainId, address) {
      try {
        const client = clientFor(chainId);
        const read = <F extends 'owner' | 'agent' | 'router' | 'quote' | 'paused'>(f: F) =>
          client.readContract({ address, abi: aetherVaultAbi, functionName: f });
        const [owner, agent, router, quote, paused] = await Promise.all([
          read('owner'),
          read('agent'),
          read('router'),
          read('quote'),
          read('paused'),
        ]);
        return { owner, agent, router, quote, paused };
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
    /** The vault's AetherVault on this market's chain: funds sit there and swaps go through it. */
    contract?: `0x${string}`;
  },
): Promise<{ ok: true; plan: LiveSwapPlan } | { ok: false; code: string; reason: string }> {
  const token = LIVE_TOKENS[input.symbol];
  const venue = venueFor(input.symbol);
  if (!token || !venue)
    return { ok: false, code: 'LIVE_VENUE', reason: `${input.symbol} has no live venue` };
  const buy = input.side === 'buy';
  const tokenIn = buy ? venue.cash : token;
  const tokenOut = buy ? token : venue.cash;
  const amountIn = buy ? (input.micros ?? 0n) : toTokenUnits(input.qty18 ?? 0n, token.decimals);
  if (amountIn <= 0n) return { ok: false, code: 'BAD_AMOUNT', reason: 'Nothing to swap' };
  const inSymbol = buy ? venue.cashSymbol : input.symbol;

  const holder = input.contract ?? input.wallet;
  const where = input.contract ? 'The vault contract' : 'The wallet';
  const held = await chain.balance(venue.chainId, tokenIn.address, holder);
  if (held < amountIn) {
    return {
      ok: false,
      code: 'LIVE_FUNDS',
      reason: buy
        ? `${where} holds ${formatUnits(held, tokenIn.decimals)} ${inSymbol} on ${venue.name}, less than this order's ${formatUnits(amountIn, tokenIn.decimals)}`
        : `${where} holds less ${inSymbol} on ${venue.name} than this sell`,
    };
  }

  const q = await chain.bestQuote(venue.chainId, tokenIn.address, tokenOut.address, amountIn);
  if (!q || q.amountOut <= 0n) {
    return {
      ok: false,
      code: 'LIVE_VENUE',
      reason: `No Uniswap pool on ${venue.name} can fill this ${input.symbol} order now`,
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
  if (input.contract) {
    // Through the vault contract: it approves the router itself, pays the output back to
    // itself and enforces its own oracle floor, caps and deadline on chain.
    const swapData = encodeFunctionData({
      abi: aetherVaultAbi,
      functionName: 'swap',
      args: [tokenIn.address, tokenOut.address, q.fee, amountIn, amountOutMin, BigInt(deadline)],
    });
    return {
      ok: true,
      plan: {
        chainId: venue.chainId,
        wallet: input.wallet,
        contract: input.contract,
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
        transactions: [
          {
            to: input.contract,
            data: swapData,
            value: '0',
            chainId: venue.chainId,
            description: `${buy ? 'Buy' : 'Sell'} ${input.symbol} through the on-chain vault on ${venue.name} (Uniswap fee tier ${q.fee / 10_000}%), valid for ${LIVE_DEADLINE_SEC / 60} minutes`,
          },
        ],
      },
    };
  }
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
  const allowance = await chain.allowance(
    venue.chainId,
    tokenIn.address,
    input.wallet,
    venue.router,
  );
  if (allowance < amountIn) {
    transactions.push({
      to: tokenIn.address,
      data: encodeFunctionData({
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [venue.router, amountIn],
      }),
      value: '0',
      chainId: venue.chainId,
      description: `Approve the Uniswap router to spend exactly this order's ${inSymbol}`,
    });
  }
  transactions.push({
    to: venue.router,
    data: swapData,
    value: '0',
    chainId: venue.chainId,
    description: `${buy ? 'Buy' : 'Sell'} ${input.symbol} on Uniswap v3 on ${venue.name} (fee tier ${q.fee / 10_000}%), valid for ${LIVE_DEADLINE_SEC / 60} minutes`,
  });
  return {
    ok: true,
    plan: {
      chainId: venue.chainId,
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
  const venue = LIVE_VENUES[plan.chainId];
  if (!venue) return { ok: false, reason: 'Unknown LIVE chain', final: true };
  const tx = await chain.transaction(plan.chainId, hash);
  if (!tx) return { ok: false, reason: 'Transaction not found or not mined yet', final: false };
  if (tx.from.toLowerCase() !== plan.wallet.toLowerCase())
    return { ok: false, reason: 'The transaction was not sent by the vault wallet', final: true };
  const target = plan.contract ?? venue.router;
  if (tx.to?.toLowerCase() !== target.toLowerCase())
    return {
      ok: false,
      reason: plan.contract
        ? 'The transaction is not a call to the vault contract'
        : 'The transaction is not a call to the Uniswap router',
      final: true,
    };
  if (tx.input.toLowerCase() !== plan.swapData.toLowerCase())
    return { ok: false, reason: 'The transaction is not the swap this order built', final: true };
  if (tx.status !== 'success')
    return { ok: false, reason: 'The swap reverted on chain', final: true };
  let amountIn = 0n;
  let amountOut = 0n;
  const wallet = (plan.contract ?? plan.wallet).toLowerCase();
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
      // A vault contract's swap fee on a sell is paid out of the proceeds: count the net. (On a
      // buy the fee leaves in the input token, so it is already part of amountIn, the cost.)
      if (addr === plan.tokenOut.toLowerCase() && ev.args.from.toLowerCase() === wallet)
        amountOut -= ev.args.value;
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

/** Dollar tokens across every LIVE venue (USDC + USDG), in micro-USD. */
export async function liveCash(
  chain: LiveChain,
  wallet: `0x${string}`,
  /** Vault contracts by chain: where one is registered, its balance counts instead. */
  contracts: Readonly<Record<number, `0x${string}`>> = {},
): Promise<{ totalMicros: bigint; byVenue: { venue: LiveVenue; micros: bigint }[] }> {
  const byVenue = await Promise.all(
    Object.values(LIVE_VENUES).map(async (venue) => ({
      venue,
      micros: await chain.balance(
        venue.chainId,
        venue.cash.address,
        contracts[venue.chainId] ?? wallet,
      ),
    })),
  );
  return { totalMicros: byVenue.reduce((a, b) => a + b.micros, 0n), byVenue };
}

export type VaultDeployment =
  { ok: true; address: `0x${string}`; state: VaultContractState } | { ok: false; reason: string };

/**
 * Checks that `hash` deployed an unmodified AetherVault on `chainId` for this venue: the
 * creation code is exactly the compiled contract (constructor arguments follow it), and the
 * deployed vault trades on that chain's Uniswap router against its dollar token.
 */
export async function verifyVaultDeployment(
  chain: LiveChain,
  chainId: number,
  hash: Hex,
): Promise<VaultDeployment> {
  const venue = LIVE_VENUES[chainId];
  if (!venue) return { ok: false, reason: 'No LIVE venue on that chain' };
  const tx = await chain.transaction(chainId, hash);
  if (!tx) return { ok: false, reason: 'Transaction not found or not mined yet' };
  if (tx.status !== 'success') return { ok: false, reason: 'The deployment reverted' };
  if (tx.to !== null || !tx.contractAddress)
    return { ok: false, reason: 'That transaction did not create a contract' };
  if (!tx.input.toLowerCase().startsWith(aetherVaultBytecode.toLowerCase()))
    return { ok: false, reason: `The contract is not the ${BRAND} vault contract` };
  const address = getAddress(tx.contractAddress);
  const state = await chain.readVault(chainId, address);
  if (!state) return { ok: false, reason: 'Could not read the vault contract; try again' };
  if (state.router.toLowerCase() !== venue.router.toLowerCase())
    return { ok: false, reason: `The vault does not use the Uniswap router on ${venue.name}` };
  if (state.quote.toLowerCase() !== venue.cash.address.toLowerCase())
    return { ok: false, reason: `The vault is not funded in ${venue.cashSymbol}` };
  return { ok: true, address, state };
}
