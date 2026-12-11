import {
  decodeFunctionData,
  encodeAbiParameters,
  keccak256,
  parseAbi,
  toHex,
  type Hex,
} from 'viem';
import { describe, expect, it } from 'vitest';
import {
  fromTokenUnits,
  impliedPriceE8,
  LIVE_TOKENS,
  LIVE_USDC,
  planLiveSwap,
  toTokenUnits,
  UNISWAP,
  verifyLiveSwap,
  type LiveChain,
} from '../src/live.js';

const WALLET = '0x1111111111111111111111111111111111111111' as const;
const ROUTER_ABI = parseAbi([
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
]);
const TRANSFER = keccak256(toHex('Transfer(address,address,uint256)'));
const topicAddr = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;

function chain(over: Partial<LiveChain> = {}): LiveChain {
  return {
    // $1000 USDC buys 0.5 ETH (price $2000) at fee 500.
    bestQuote: (tokenIn, _out, amountIn) =>
      Promise.resolve(
        tokenIn === LIVE_USDC.address
          ? { amountOut: (amountIn * 10n ** 18n) / 2000_000000n, fee: 500 }
          : { amountOut: (amountIn * 2000_000000n) / 10n ** 18n, fee: 500 },
      ),
    allowance: () => Promise.resolve(0n),
    balance: () => Promise.resolve(10n ** 12n),
    transaction: () => Promise.resolve(null),
    ...over,
  };
}

describe('live swaps', () => {
  const now = new Date('2026-12-12T00:00:00Z');

  it('converts units and implied prices', () => {
    expect(toTokenUnits(10n ** 18n, 8)).toBe(10n ** 8n);
    expect(fromTokenUnits(10n ** 8n, 8)).toBe(10n ** 18n);
    // 1000 USDC for 0.5 ETH = $2000.00000000
    expect(impliedPriceE8(1000_000000n, 5n * 10n ** 17n, 18)).toBe(2000_00000000n);
  });

  it('builds approve + deadline-bound swap paying the vault wallet', async () => {
    const r = await planLiveSwap(chain(), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'ETH',
      micros: 1000_000000n,
      oraclePriceE8: 2000_00000000n,
      now,
    });
    if (!r.ok) throw new Error(r.reason);
    expect(r.plan.transactions).toHaveLength(2);
    expect(r.plan.transactions[0]?.to).toBe(LIVE_USDC.address);
    const swap = r.plan.transactions[1];
    expect(swap?.to).toBe(UNISWAP.swapRouter02);
    const outer = decodeFunctionData({ abi: ROUTER_ABI, data: r.plan.swapData });
    expect(outer.functionName).toBe('multicall');
    if (outer.functionName !== 'multicall') throw new Error(outer.functionName);
    const [deadline, calls] = outer.args;
    expect(deadline).toBe(BigInt(Math.floor(now.getTime() / 1000) + 300));
    const inner = decodeFunctionData({ abi: ROUTER_ABI, data: calls[0] as Hex });
    if (inner.functionName !== 'exactInputSingle') throw new Error(inner.functionName);
    const p = inner.args[0];
    expect(p.recipient.toLowerCase()).toBe(WALLET);
    expect(p.amountIn).toBe(1000_000000n);
    expect(p.tokenOut).toBe(LIVE_TOKENS.ETH?.address);
    // 0.5% below the 0.5 ETH quote.
    expect(p.amountOutMinimum).toBe((5n * 10n ** 17n * 9950n) / 10000n);
  });

  it('skips the approval when the allowance covers it, refuses far-off pool prices and unknown markets', async () => {
    const ok = await planLiveSwap(chain({ allowance: () => Promise.resolve(10n ** 30n) }), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'ETH',
      micros: 1000_000000n,
      oraclePriceE8: 2000_00000000n,
      now,
    });
    expect(ok.ok && ok.plan.transactions.length).toBe(1);
    const off = await planLiveSwap(chain(), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'ETH',
      micros: 1000_000000n,
      oraclePriceE8: 1900_00000000n,
      now,
    });
    expect(off.ok ? '' : off.code).toBe('DEX_PRICE');
    const none = await planLiveSwap(chain(), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'NVDA',
      micros: 1n,
      oraclePriceE8: 1n,
      now,
    });
    expect(none.ok ? '' : none.code).toBe('LIVE_VENUE');
  });

  it('verifies the mined swap and reads the real amounts', async () => {
    const r = await planLiveSwap(chain(), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'ETH',
      micros: 1000_000000n,
      oraclePriceE8: 2000_00000000n,
      now,
    });
    if (!r.ok) throw new Error(r.reason);
    const plan = r.plan;
    const weth = LIVE_TOKENS.ETH?.address as `0x${string}`;
    type Mined = NonNullable<Awaited<ReturnType<LiveChain['transaction']>>>;
    const mined: Mined = {
      from: WALLET,
      to: UNISWAP.swapRouter02,
      input: plan.swapData,
      status: 'success',
      logs: [
        {
          address: LIVE_USDC.address,
          topics: [
            TRANSFER,
            topicAddr(WALLET),
            topicAddr('0x2222222222222222222222222222222222222222'),
          ],
          data: encodeAbiParameters([{ type: 'uint256' }], [1000_000000n]),
        },
        {
          address: weth,
          topics: [
            TRANSFER,
            topicAddr('0x2222222222222222222222222222222222222222'),
            topicAddr(WALLET),
          ],
          data: encodeAbiParameters([{ type: 'uint256' }], [499n * 10n ** 15n]),
        },
      ],
    };
    const good = await verifyLiveSwap(
      chain({ transaction: () => Promise.resolve(mined) }),
      plan,
      '0xab',
    );
    expect(good).toEqual({ ok: true, amountIn: 1000_000000n, amountOut: 499n * 10n ** 15n });

    const other = await verifyLiveSwap(
      chain({
        transaction: () =>
          Promise.resolve({ ...mined, from: '0x3333333333333333333333333333333333333333' }),
      }),
      plan,
      '0xab',
    );
    expect(other.ok ? '' : other.reason).toMatch(/not sent by the vault wallet/);
    const tampered = await verifyLiveSwap(
      chain({ transaction: () => Promise.resolve({ ...mined, input: '0xdeadbeef' }) }),
      plan,
      '0xab',
    );
    expect(tampered.ok ? '' : tampered.reason).toMatch(/not the swap this order built/);
    const reverted = await verifyLiveSwap(
      chain({ transaction: () => Promise.resolve<Mined>({ ...mined, status: 'reverted' }) }),
      plan,
      '0xab',
    );
    expect(reverted.ok).toBe(false);
    const missing = await verifyLiveSwap(chain(), plan, '0xab');
    expect(missing.ok ? true : missing.final).toBe(false);
  });
});
