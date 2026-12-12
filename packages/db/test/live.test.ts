import {
  decodeFunctionData,
  encodeAbiParameters,
  keccak256,
  parseAbi,
  toHex,
  type Hex,
} from 'viem';
import { aetherVaultAbi, aetherVaultBytecode } from '@aetherpay/contracts';
import { describe, expect, it } from 'vitest';
import {
  fromTokenUnits,
  impliedPriceE8,
  LIVE_TOKENS,
  LIVE_USDC,
  LIVE_USDG,
  liveCash,
  planLiveSwap,
  UNISWAP_ROBINHOOD,
  venueFor,
  verifyVaultDeployment,
  VAULT_FEEDS,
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
    bestQuote: (_chain, tokenIn, _out, amountIn) =>
      Promise.resolve(
        tokenIn === LIVE_USDC.address
          ? { amountOut: (amountIn * 10n ** 18n) / 2000_000000n, fee: 500 }
          : { amountOut: (amountIn * 2000_000000n) / 10n ** 18n, fee: 500 },
      ),
    allowance: () => Promise.resolve(0n),
    balance: () => Promise.resolve(10n ** 12n),
    transaction: () => Promise.resolve(null),
    readVault: () => Promise.resolve(null),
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

    // A sell through a vault contract with a swap fee: the fee paid out is not proceeds.
    const vaultAddr = '0x4444444444444444444444444444444444444444';
    const pool = '0x2222222222222222222222222222222222222222';
    const log = (token: string, from: string, to: string, value: bigint) => ({
      address: token,
      topics: [TRANSFER, topicAddr(from), topicAddr(to)],
      data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    });
    const sell = await verifyLiveSwap(
      chain({
        transaction: () =>
          Promise.resolve<Mined>({
            ...mined,
            to: vaultAddr,
            logs: [
              log(weth, vaultAddr, pool, 5n * 10n ** 17n),
              log(LIVE_USDC.address, pool, vaultAddr, 1000_000000n),
              log(
                LIVE_USDC.address,
                vaultAddr,
                '0x5555555555555555555555555555555555555555',
                1_000000n,
              ),
            ],
          }),
      }),
      { ...plan, contract: vaultAddr, side: 'sell', tokenIn: weth, tokenOut: LIVE_USDC.address },
      '0xab',
    );
    expect(sell).toEqual({ ok: true, amountIn: 5n * 10n ** 17n, amountOut: 999_000000n });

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

describe('live stock tokens (Robinhood Chain)', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  // $1000 USDG buys 2.5 TSLA ($400) at fee 3000.
  const rh = (over: Partial<LiveChain> = {}) =>
    chain({
      bestQuote: (_c, tokenIn, _out, amountIn) =>
        Promise.resolve(
          tokenIn === LIVE_USDG.address
            ? { amountOut: (amountIn * 10n ** 18n) / 400_000000n, fee: 3000 }
            : { amountOut: (amountIn * 400_000000n) / 10n ** 18n, fee: 3000 },
        ),
      ...over,
    });

  it('routes stocks to Uniswap on Robinhood Chain, paid in USDG', async () => {
    expect(venueFor('TSLA')?.chainId).toBe(4663);
    expect(venueFor('ETH')?.chainId).toBe(42161);
    expect(venueFor('ORCL')).toBeNull();
    const seen: number[] = [];
    const r = await planLiveSwap(
      rh({
        balance: (c) => {
          seen.push(c);
          return Promise.resolve(10n ** 12n);
        },
      }),
      {
        wallet: WALLET,
        side: 'buy',
        symbol: 'TSLA',
        micros: 1000_000000n,
        oraclePriceE8: 400_00000000n,
        now,
      },
    );
    if (!r.ok) throw new Error(r.reason);
    expect(seen).toEqual([4663]);
    expect(r.plan.chainId).toBe(4663);
    expect(r.plan.tokenIn).toBe(LIVE_USDG.address);
    expect(r.plan.tokenOut).toBe(LIVE_TOKENS.TSLA?.address);
    expect(r.plan.transactions.map((t) => [t.to, t.chainId])).toEqual([
      [LIVE_USDG.address, 4663],
      [UNISWAP_ROBINHOOD.swapRouter02, 4663],
    ]);
  });

  it('refuses a buy the wallet cannot pay for on that chain', async () => {
    const r = await planLiveSwap(rh({ balance: () => Promise.resolve(5_000000n) }), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'TSLA',
      micros: 1000_000000n,
      oraclePriceE8: 400_00000000n,
      now,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('LIVE_FUNDS');
    expect(r.reason).toContain('5 USDG on Robinhood Chain');
  });

  it('only accepts the swap on the Robinhood router', async () => {
    const r = await planLiveSwap(rh(), {
      wallet: WALLET,
      side: 'buy',
      symbol: 'TSLA',
      micros: 1000_000000n,
      oraclePriceE8: 400_00000000n,
      now,
    });
    if (!r.ok) throw new Error(r.reason);
    const asked: number[] = [];
    const mined = {
      from: WALLET,
      to: UNISWAP.swapRouter02, // the Arbitrum router: wrong chain's contract
      input: r.plan.swapData,
      status: 'success' as const,
      logs: [],
    };
    const v = await verifyLiveSwap(
      chain({
        transaction: (c) => {
          asked.push(c);
          return Promise.resolve(mined);
        },
      }),
      r.plan,
      `0x${'aa'.repeat(32)}`,
    );
    expect(asked).toEqual([4663]);
    expect(v).toMatchObject({ ok: false, final: true });
  });

  it('adds up dollar tokens across venues', async () => {
    const cash = await liveCash(
      chain({ balance: (c) => Promise.resolve(c === 4663 ? 7_000000n : 3_000000n) }),
      WALLET,
    );
    expect(cash.totalMicros).toBe(10_000000n);
    expect(cash.byVenue.map((b) => b.venue.cashSymbol).sort()).toEqual(['USDC', 'USDG']);
  });
});

describe('on-chain vault contract', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  const VAULT = '0x2222222222222222222222222222222222222222' as const;

  it('has a same-chain feed for every LIVE market', () => {
    for (const sym of Object.keys(LIVE_TOKENS))
      expect(VAULT_FEEDS[sym]).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it('swaps through the contract, paid from and to the contract', async () => {
    const seen: string[] = [];
    const r = await planLiveSwap(
      chain({
        balance: (_c, _t, owner) => {
          seen.push(owner);
          return Promise.resolve(10n ** 12n);
        },
      }),
      {
        wallet: WALLET,
        contract: VAULT,
        side: 'buy',
        symbol: 'ETH',
        micros: 1000_000000n,
        oraclePriceE8: 2000_00000000n,
        now,
      },
    );
    if (!r.ok) throw new Error(r.reason);
    expect(seen).toEqual([VAULT]);
    expect(r.plan.contract).toBe(VAULT);
    expect(r.plan.transactions).toHaveLength(1); // no approval: the contract approves itself
    expect(r.plan.transactions[0]?.to).toBe(VAULT);
    const call = decodeFunctionData({ abi: aetherVaultAbi, data: r.plan.swapData });
    expect(call.functionName).toBe('swap');
    if (call.functionName !== 'swap') return;
    expect(call.args[0]).toBe(LIVE_USDC.address);
    expect(call.args[3]).toBe(1000_000000n);
    expect(call.args[5]).toBe(BigInt(r.plan.deadline));

    const transfer = (token: string, from: string, to: string, value: bigint) => ({
      address: token,
      topics: [TRANSFER, topicAddr(from), topicAddr(to)],
      data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    });
    const pool = '0x3333333333333333333333333333333333333333';
    const mined = {
      from: WALLET,
      to: VAULT,
      input: r.plan.swapData,
      status: 'success' as const,
      logs: [
        transfer(LIVE_USDC.address, VAULT, pool, 1000_000000n),
        transfer(LIVE_TOKENS.ETH?.address ?? '', pool, VAULT, 5n * 10n ** 17n),
      ],
    };
    const ok = await verifyLiveSwap(
      chain({ transaction: () => Promise.resolve(mined) }),
      r.plan,
      `0x${'ab'.repeat(32)}`,
    );
    expect(ok).toEqual({ ok: true, amountIn: 1000_000000n, amountOut: 5n * 10n ** 17n });
    const direct = await verifyLiveSwap(
      chain({ transaction: () => Promise.resolve({ ...mined, to: UNISWAP.swapRouter02 }) }),
      r.plan,
      `0x${'ab'.repeat(32)}`,
    );
    expect(direct).toMatchObject({ ok: false, final: true });
  });

  it('accepts only an unmodified AetherVault on the right router and dollar token', async () => {
    const created = {
      from: WALLET,
      to: null,
      input: `${aetherVaultBytecode}${'00'.repeat(64)}` as Hex,
      status: 'success' as const,
      logs: [],
      contractAddress: VAULT,
    };
    const state = {
      owner: WALLET,
      agent: WALLET,
      router: UNISWAP.swapRouter02,
      quote: LIVE_USDC.address,
      paused: false,
    };
    const live = (over: Partial<LiveChain> = {}) =>
      chain({
        transaction: () => Promise.resolve(created),
        readVault: () => Promise.resolve(state),
        ...over,
      });
    const hash = `0x${'cd'.repeat(32)}` as const;
    expect(await verifyVaultDeployment(live(), 42161, hash)).toMatchObject({
      ok: true,
      address: VAULT,
    });
    expect(
      await verifyVaultDeployment(
        live({ transaction: () => Promise.resolve({ ...created, input: '0x6080dead' }) }),
        42161,
        hash,
      ),
    ).toMatchObject({ ok: false, reason: 'The contract is not the Privex Labs vault contract' });
    expect(
      await verifyVaultDeployment(
        live({
          readVault: () => Promise.resolve({ ...state, router: UNISWAP_ROBINHOOD.swapRouter02 }),
        }),
        42161,
        hash,
      ),
    ).toMatchObject({ ok: false });
    expect(
      await verifyVaultDeployment(
        live({ readVault: () => Promise.resolve({ ...state, quote: LIVE_USDG.address }) }),
        42161,
        hash,
      ),
    ).toMatchObject({ ok: false });
    expect(await verifyVaultDeployment(live(), 1, hash)).toMatchObject({ ok: false });
  });
});
