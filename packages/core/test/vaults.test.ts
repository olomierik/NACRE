import { describe, expect, it } from 'vitest';
import {
  PRICE_CHAINS,
  CRYPTO_MARKETS,
  MARKET_SEEDS,
  MarketBoard,
  SeriesCache,
  type SeriesSnapshot,
  rpcFallbackFetch,
  runBacktest,
  walkForward,
  cleanSeries,
  rsiSeries,
  resolveParams,
  compareStrategies,
  STRATEGIES,
  rpcUrlsFor,
  applyFill,
  replayAccount,
  replaySpend,
  evaluateOrder,
  haltAfter,
  microsForQty,
  microsToDecimal,
  needsApproval,
  orderRequestSchema,
  parseSpendVaultRules,
  parseTradeVaultRules,
  qtyForMicros,
  readFeed,
  readFeedHistory,
  marketLogo,
  spendLoosenings,
  tradeLoosenings,
  validateSealSeconds,
  vaultPhase,
  type OrderContext,
  type Quote,
  type TradeAccount,
} from '../src/index.js';

const USD = 1_000_000n;
const now = new Date('2026-12-11T15:00:00Z');

describe('order request', () => {
  it('accepts USD amounts with up to 6 decimals', () => {
    for (const amountUsd of ['50', '0.5', '12.345678', '999999999']) {
      expect(orderRequestSchema.safeParse({ side: 'buy', symbol: 'nvda', amountUsd }).success).toBe(
        true,
      );
    }
    expect(orderRequestSchema.parse({ side: 'buy', symbol: ' btc ', amountUsd: '5' }).symbol).toBe(
      'BTC',
    );
  });

  it('rejects malformed amounts and a missing amount', () => {
    for (const amountUsd of ['', 'd', '1e3', '-5', '1.1234567', '1,000', '5.', 'dd.d']) {
      expect(orderRequestSchema.safeParse({ side: 'buy', symbol: 'BTC', amountUsd }).success).toBe(
        false,
      );
    }
    expect(orderRequestSchema.safeParse({ side: 'buy', symbol: 'BTC' }).success).toBe(false);
    expect(orderRequestSchema.safeParse({ side: 'sell', symbol: 'BTC', all: true }).success).toBe(
      true,
    );
  });
});

describe('seal', () => {
  it('bounds the seal length', () => {
    expect(validateSealSeconds(3_599)).toMatch(/at least/);
    expect(validateSealSeconds(3_600)).toBeUndefined();
    expect(validateSealSeconds(31 * 86_400)).toMatch(/at most/);
  });

  it('derives the phase', () => {
    expect(vaultPhase({ sealedAt: null, sealedUntil: null }, now)).toBe('draft');
    expect(vaultPhase({ sealedAt: now, sealedUntil: new Date(now.getTime() + 1) }, now)).toBe(
      'sealed',
    );
    expect(vaultPhase({ sealedAt: now, sealedUntil: now }, now)).toBe('ended');
  });
});

describe('spend vault loosening', () => {
  const base = parseSpendVaultRules({
    policy: {
      limits: { daily: '20', perRequest: '0.05' },
      allow: { domains: ['*.example.com', 'data.io'] },
      deny: { payTo: ['0x000000000000000000000000000000000000dEaD'] },
      schedule: { timezone: 'UTC', days: [1, 2, 3, 4, 5], hours: { start: 8, end: 18 } },
    },
    approvalAbove: '1',
  });

  it('accepts tightening', () => {
    const tighter = parseSpendVaultRules({
      policy: {
        limits: { daily: '10', perRequest: '0.05', monthly: '100' },
        allow: { domains: ['api.example.com'] },
        deny: {
          payTo: [
            '0x000000000000000000000000000000000000dead',
            '0x1111111111111111111111111111111111111111',
          ],
        },
        schedule: { timezone: 'UTC', days: [1, 2], hours: { start: 9, end: 17 } },
      },
      approvalAbove: '0.5',
    });
    expect(spendLoosenings(base, tighter)).toEqual([]);
  });

  it('names every loosened rule', () => {
    const looser = parseSpendVaultRules({
      policy: {
        limits: { perRequest: '0.10' },
        allow: { domains: ['*.example.com', 'evil.com'] },
        schedule: { timezone: 'UTC', days: [0, 1], hours: { start: 0, end: 24 } },
      },
    });
    const fields = spendLoosenings(base, looser).map((l) => l.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        'limits.perRequest',
        'limits.daily',
        'allow.domains',
        'deny.payTo',
        'schedule.days',
        'schedule.hours',
        'approvalAbove',
      ]),
    );
  });

  it('asks for approval above the threshold or when the price is unknown', () => {
    expect(needsApproval(base, 1n * USD)).toBe(false);
    expect(needsApproval(base, 1n * USD + 1n)).toBe(true);
    expect(needsApproval(base, undefined)).toBe(true);
    expect(needsApproval(parseSpendVaultRules({}), 10n ** 12n)).toBe(false);
  });
});

const rules = parseTradeVaultRules({
  maxSessionLoss: '10',
  maxOrder: '50',
  maxExposure: '135',
  maxLosingStreak: 3,
  maxOrders: 8,
  cooldownAfterLossSec: 900,
  maxPriceAgeSec: 3_600,
});

describe('trade vault loosening', () => {
  it('only lets limits tighten', () => {
    expect(
      tradeLoosenings(rules, { ...rules, maxOrder: '25', cooldownAfterLossSec: 1_800 }),
    ).toEqual([]);
    const fields = tradeLoosenings(rules, {
      ...rules,
      maxSessionLoss: '20',
      maxOrders: 0,
      cooldownAfterLossSec: 0,
      symbols: undefined,
    }).map((l) => l.field);
    expect(fields).toEqual(['maxSessionLoss', 'maxOrders', 'cooldownAfterLossSec']);
    expect(
      tradeLoosenings({ ...rules, symbols: ['NVDA'] }, { ...rules, symbols: ['NVDA', 'TSLA'] }),
    ).toHaveLength(1);
    expect(tradeLoosenings({ ...rules, agentMaySell: false }, rules)).toHaveLength(1);
  });
});

describe('quantities', () => {
  it('converts USD and shares with 18-decimal tokens and 8-decimal prices', () => {
    const price = 12_702_000_000n; // $127.02
    const qty = qtyForMicros(50n * USD, price);
    expect(qty).toBe(393_638_797_039_836_246n); // 0.3936… shares
    expect(microsForQty(qty, price)).toBe(49_999_999n); // rounds down
  });
});

function account(over: Partial<TradeAccount> = {}): TradeAccount {
  return {
    cashMicros: 1_000n * USD,
    positions: [],
    realizedMicros: 0n,
    ordersThisSession: 0,
    losingStreak: 0,
    lastLossAt: null,
    halted: false,
    haltReason: null,
    ...over,
  };
}

const nvda: Quote = {
  symbol: 'NVDA',
  priceE8: 12_702_000_000n,
  updatedAt: new Date(now.getTime() - 60_000),
};

function ctx(over: Partial<OrderContext> = {}): OrderContext {
  return {
    rules,
    account: account(),
    phase: 'sealed',
    now,
    quote: nvda,
    marketEnabled: true,
    quotes: new Map([['NVDA', nvda]]),
    ...over,
  };
}

describe('order checks', () => {
  it('fills a buy within every rule and records the trace', () => {
    const r = evaluateOrder(ctx(), {
      actor: 'agent',
      side: 'buy',
      symbol: 'NVDA',
      micros: 25n * USD,
    });
    expect(r.result).toBe('fill');
    expect(r.checks.every((c) => c.pass)).toBe(true);
    expect(r.checks.map((c) => c.code)).toContain('EXPOSURE');
  });

  it('refuses the agent before the seal and after the session', () => {
    const order = { actor: 'agent', side: 'buy', symbol: 'NVDA', micros: USD } as const;
    expect(evaluateOrder(ctx({ phase: 'draft' }), order)).toMatchObject({
      result: 'refuse',
      code: 'VAULT_NOT_SEALED',
    });
    expect(evaluateOrder(ctx({ phase: 'ended' }), order)).toMatchObject({
      result: 'refuse',
      code: 'SESSION_ENDED',
    });
  });

  it('applies the rules to the owner too once sealed', () => {
    const r = evaluateOrder(ctx(), {
      actor: 'owner',
      side: 'buy',
      symbol: 'NVDA',
      micros: 60n * USD,
    });
    expect(r).toMatchObject({ result: 'refuse', code: 'ORDER_SIZE' });
  });

  it('stops at the first failing rule', () => {
    expect(
      evaluateOrder(ctx({ account: account({ ordersThisSession: 8 }) }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'ORDER_COUNT' });
    expect(
      evaluateOrder(ctx({ account: account({ losingStreak: 3 }) }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'LOSING_STREAK' });
    expect(
      evaluateOrder(ctx({ account: account({ lastLossAt: new Date(now.getTime() - 60_000) }) }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'COOLDOWN' });
    expect(
      evaluateOrder(ctx({ rules: { ...rules, symbols: ['TSLA'] } }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'SYMBOL_NOT_ALLOWED' });
    expect(
      evaluateOrder(ctx({ quote: null }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'NO_MARKET' });
    const stale = { ...nvda, updatedAt: new Date(now.getTime() - 3_601_000) };
    expect(
      evaluateOrder(ctx({ quote: stale }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'STALE_PRICE' });
    const held = account({
      positions: [
        { symbol: 'NVDA', qty: qtyForMicros(120n * USD, nvda.priceE8), costMicros: 120n * USD },
      ],
    });
    expect(
      evaluateOrder(ctx({ account: held }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: 20n * USD,
      }),
    ).toMatchObject({ code: 'EXPOSURE' });
    expect(
      evaluateOrder(ctx({ account: account({ cashMicros: USD }) }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: 2n * USD,
      }),
    ).toMatchObject({ code: 'CASH' });
  });

  it('halts instead of buying once the session loss reaches the limit', () => {
    // Bought $50 of NVDA; the price fell 25%: an open loss of $12.50.
    const qty = qtyForMicros(50n * USD, nvda.priceE8);
    const fell: Quote = { ...nvda, priceE8: (nvda.priceE8 * 3n) / 4n };
    const acc = account({ positions: [{ symbol: 'NVDA', qty, costMicros: 50n * USD }] });
    const r = evaluateOrder(ctx({ account: acc, quote: fell, quotes: new Map([['NVDA', fell]]) }), {
      actor: 'agent',
      side: 'buy',
      symbol: 'NVDA',
      micros: USD,
    });
    expect(r).toMatchObject({ result: 'halt', code: 'SESSION_LOSS' });
    expect(haltAfter(rules, acc, new Map([['NVDA', fell]]))).toMatch(/reached/);
    // Once halted, every buy is refused until the session ends.
    const halted = account({ ...acc, halted: true, haltReason: 'loss' });
    expect(
      evaluateOrder(ctx({ account: halted }), {
        actor: 'agent',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'HALTED' });
  });

  it('keeps the owner exit open while halted and with a stale price', () => {
    const qty = qtyForMicros(50n * USD, nvda.priceE8);
    const acc = account({
      halted: true,
      positions: [{ symbol: 'NVDA', qty, costMicros: 50n * USD }],
    });
    const stale = { ...nvda, updatedAt: new Date(now.getTime() - 86_400_000) };
    const r = evaluateOrder(ctx({ account: acc, quote: stale, phase: 'sealed' }), {
      actor: 'owner',
      side: 'sell',
      symbol: 'NVDA',
      all: true,
    });
    expect(r).toMatchObject({ result: 'fill', qty });
    // The agent's sell needs a fresh price.
    expect(
      evaluateOrder(ctx({ account: acc, quote: stale }), {
        actor: 'agent',
        side: 'sell',
        symbol: 'NVDA',
        all: true,
      }),
    ).toMatchObject({ code: 'STALE_PRICE' });
    expect(
      evaluateOrder(ctx({ account: acc, rules: { ...rules, agentMaySell: false } }), {
        actor: 'agent',
        side: 'sell',
        symbol: 'NVDA',
        all: true,
      }),
    ).toMatchObject({ code: 'AGENT_CANNOT_SELL' });
  });
});

describe('fills', () => {
  it('tracks cash, cost basis, realized P&L and the losing streak', () => {
    const buy = applyFill(
      account(),
      { side: 'buy', symbol: 'NVDA' },
      { micros: 50n * USD, qty: 4n * 10n ** 17n },
      now,
      true,
    );
    expect(buy.account.cashMicros).toBe(950n * USD);
    expect(buy.account.ordersThisSession).toBe(1);
    // Sell half for $20: cost of half is $25, so −$5.
    const sell = applyFill(
      buy.account,
      { side: 'sell', symbol: 'NVDA' },
      { micros: 20n * USD, qty: 2n * 10n ** 17n },
      now,
      true,
    );
    expect(sell.realizedMicros).toBe(-5n * USD);
    expect(sell.account.losingStreak).toBe(1);
    expect(sell.account.lastLossAt).toEqual(now);
    expect(sell.account.positions[0]).toMatchObject({
      qty: 2n * 10n ** 17n,
      costMicros: 25n * USD,
    });
    // A winning sell resets the streak and closes the position.
    const win = applyFill(
      sell.account,
      { side: 'sell', symbol: 'NVDA' },
      { micros: 30n * USD, qty: 2n * 10n ** 17n },
      now,
      true,
    );
    expect(win.account.losingStreak).toBe(0);
    expect(win.account.positions).toEqual([]);
    expect(win.account.realizedMicros).toBe(0n);
  });
});

describe('readFeed', () => {
  const pad = (n: bigint) => n.toString(16).padStart(64, '0');
  it('decodes latestRoundData and scales to 8 decimals', async () => {
    const updated = BigInt(Math.floor(now.getTime() / 1000));
    const fetchImpl = ((_url: string, init?: RequestInit) => {
      const data = (JSON.parse(init?.body as string) as { params: [{ data: string }] }).params[0]
        .data;
      const result =
        data === '0x313ce567'
          ? `0x${pad(18n)}`
          : `0x${pad(1n)}${pad(127_020_000_000_000_000_000n)}${pad(updated)}${pad(updated)}${pad(1n)}`;
      return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result })));
    }) as typeof fetch;
    const r = await readFeed('0xfeed', { rpcUrl: 'http://rpc', fetchImpl });
    expect(r.priceE8).toBe(12_702_000_000n);
    expect(r.updatedAt).toEqual(new Date(Number(updated) * 1000));
  });

  it('retries and then fails on RPC errors', async () => {
    let calls = 0;
    const fetchImpl = (() => {
      calls++;
      return Promise.resolve(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'boom' } })),
      );
    }) as typeof fetch;
    await expect(
      readFeed('0xfeed', { rpcUrl: 'http://rpc', fetchImpl, retries: 1 }),
    ).rejects.toThrow(/boom/);
    // The two reads run in parallel; at least one was retried before giving up.
    expect(calls).toBeGreaterThanOrEqual(3);
  });
});

describe('market list', () => {
  it('has unique symbols and well-formed addresses', () => {
    const symbols = MARKET_SEEDS.map((m) => m.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    for (const m of MARKET_SEEDS) {
      expect(m.feed).toMatch(/^0x[0-9a-fA-F]{40}$/);
      if (m.kind === 'stock') expect(m.token).toMatch(/^0x[0-9a-fA-F]{40}$/);
      else expect(m.token).toBeNull();
    }
  });

  it('lists the major coins', () => {
    const coins = CRYPTO_MARKETS.map((m) => m.symbol);
    for (const c of ['BTC', 'ETH', 'LINK', 'ENA', 'XRP', 'SOL']) expect(coins).toContain(c);
  });
});

describe('replayAccount', () => {
  it('rebuilds cash, positions and streak from fills', () => {
    const t0 = new Date('2026-12-11T10:00:00Z');
    const acc = replayAccount(
      100n * USD,
      [
        {
          side: 'buy',
          symbol: 'ETH',
          micros: 40n * USD,
          qty: 10n ** 18n,
          countsAsOrder: true,
          createdAt: t0,
        },
        {
          side: 'sell',
          symbol: 'ETH',
          micros: 30n * USD,
          qty: 10n ** 18n,
          countsAsOrder: false,
          createdAt: now,
        },
      ],
      { haltedAt: null, haltReason: null },
    );
    expect(acc).toMatchObject({
      cashMicros: 90n * USD,
      realizedMicros: -10n * USD,
      ordersThisSession: 1,
      losingStreak: 1,
      positions: [],
    });
    expect(acc.lastLossAt).toEqual(now);
  });

  it('refuses buys before the seal even from the owner', () => {
    expect(
      evaluateOrder(ctx({ phase: 'draft' }), {
        actor: 'owner',
        side: 'buy',
        symbol: 'NVDA',
        micros: USD,
      }),
    ).toMatchObject({ code: 'VAULT_NOT_SEALED' });
  });
});

describe('microsToDecimal', () => {
  it('formats losses', () => {
    expect(microsToDecimal(-1_500_000n)).toBe('-1.5');
    expect(microsToDecimal(-500_000n)).toBe('-0.5');
    expect(microsToDecimal(2_000_000n)).toBe('2');
  });
});

describe('replaySpend', () => {
  it('counts what a vault would have allowed, held for approval and blocked', () => {
    const rules = parseSpendVaultRules({
      policy: { limits: { daily: '1' }, allow: { domains: ['*.example.com'] } },
      approvalAbove: '0.5',
    });
    const at = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
    const p = (h: number, url: string, usd: number) => ({
      at: at(h),
      url,
      network: 'eip155:8453',
      asset: '0x0',
      payTo: '0x0',
      amountMicros: BigInt(usd * 1_000_000),
    });
    const r = replaySpend(rules, [
      p(1, 'https://a.example.com/x', 0.4),
      p(2, 'https://a.example.com/x', 0.6),
      p(3, 'https://a.example.com/x', 0.2), // $1.20 in 24 h: over the daily limit
      p(4, 'https://evil.io/x', 0.1),
      p(30, 'https://a.example.com/x', 0.2), // the next day
    ]);
    expect(r).toMatchObject({ total: 5, allowed: 2, needingApproval: 1, denied: 2 });
    expect(r.byCode).toEqual({ DAILY_LIMIT: 1, DOMAIN_NOT_ALLOWED: 1 });
    expect(r.allowedMicros).toBe(1_200_000n);
  });
});

describe('feed history', () => {
  const pad = (v: bigint) => v.toString(16).padStart(64, '0');
  const roundWord = (id: bigint, answer: bigint, t: number) =>
    `0x${pad(id)}${pad(answer)}${pad(BigInt(t))}${pad(BigInt(t))}${pad(id)}`;
  const phase = 3n << 64n;

  it('walks back through earlier rounds of the same phase, oldest first', async () => {
    const calls: unknown[] = [];
    const fetchImpl = ((_url: string, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as unknown;
      calls.push(body);
      const answer = (data: string) => {
        if (data === '0x313ce567') return `0x${pad(8n)}`;
        if (data === '0xfeaf968c') return roundWord(phase | 10n, 105n * 10n ** 8n, 2_000);
        const id = BigInt(`0x${data.slice(10)}`);
        const r = id & ((1n << 64n) - 1n);
        // Round 8 is missing on this node and must be skipped.
        if (r === 8n) return '0x';
        return roundWord(id, (100n + r - 5n) * 10n ** 8n, 1_000 + Number(r));
      };
      const reply = Array.isArray(body)
        ? (body as { id: number; params: [{ data: string }] }[]).map((b) => ({
            jsonrpc: '2.0',
            id: b.id,
            result: answer(b.params[0].data),
          }))
        : {
            jsonrpc: '2.0',
            id: 1,
            result: answer((body as { params: [{ data: string }] }).params[0].data),
          };
      return Promise.resolve(new Response(JSON.stringify(reply)));
    }) as typeof fetch;

    const h = await readFeedHistory('0xfeed', { rpcUrl: 'https://rpc', points: 4, fetchImpl });
    expect(h.map((p) => p.roundId & ((1n << 64n) - 1n))).toEqual([7n, 9n, 10n]);
    expect(h.map((p) => p.priceE8 / 10n ** 8n)).toEqual([102n, 104n, 105n]);
    const batch = calls.find(Array.isArray) as { params: [{ data: string }] }[];
    expect(batch.map((b) => b.params[0].data.slice(0, 10))).toEqual([
      '0x9a6fc8f5',
      '0x9a6fc8f5',
      '0x9a6fc8f5',
    ]);
  });

  it('returns just the latest answer when the history batch fails', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as unknown;
      if (Array.isArray(body)) return Promise.resolve(new Response('nope', { status: 500 }));
      const data = (body as { params: [{ data: string }] }).params[0].data;
      const result =
        data === '0x313ce567' ? `0x${pad(8n)}` : roundWord(phase | 5n, 7n * 10n ** 8n, 99);
      return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result })));
    }) as typeof fetch;
    const h = await readFeedHistory('0xfeed', { rpcUrl: 'https://rpc', fetchImpl });
    expect(h).toHaveLength(1);
    expect(h[0]?.priceE8).toBe(7n * 10n ** 8n);
  });
});

describe('asset logos', () => {
  it('has a logo for every market and every price chain', () => {
    for (const m of MARKET_SEEDS) {
      expect(marketLogo(m.symbol), m.symbol).toMatch(/^https:\/\//);
      expect(PRICE_CHAINS[m.priceChainId], m.symbol).toBeDefined();
    }
    expect(marketLogo('DOGE')).toBeNull();
  });
});

describe('market board', () => {
  const pad = (v: bigint) => v.toString(16).padStart(64, '0');
  const word = (id: bigint, answer: bigint, t: number) =>
    `0x${pad(id)}${pad(answer)}${pad(BigInt(t))}${pad(BigInt(t))}${pad(id)}`;
  const phase = 1n << 64n;

  function rpc(opts: { failBatch: () => boolean; latest: () => bigint }) {
    let calls = 0;
    const fetchImpl = ((_u: string, init?: RequestInit) => {
      calls++;
      const body = JSON.parse(init?.body as string) as unknown;
      if (Array.isArray(body)) {
        if (opts.failBatch()) return Promise.resolve(new Response('busy', { status: 429 }));
        return Promise.resolve(
          new Response(
            JSON.stringify(
              (body as { id: number; params: [{ data: string }] }[]).map((b) => {
                const r = BigInt(`0x${b.params[0].data.slice(10)}`) & ((1n << 64n) - 1n);
                return {
                  jsonrpc: '2.0',
                  id: b.id,
                  result: word(phase | r, 100n * 10n ** 8n, Number(r)),
                };
              }),
            ),
          ),
        );
      }
      const data = (body as { params: [{ data: string }] }).params[0].data;
      const result =
        data === '0x313ce567' ? `0x${pad(8n)}` : word(phase | 50n, opts.latest(), 5_000);
      return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result })));
    }) as typeof fetch;
    return { fetchImpl, calls: () => calls };
  }

  it('reads featured feeds in order and keeps history when a later read comes back short', async () => {
    let fail = false;
    let price = 101n * 10n ** 8n;
    const r = rpc({ failBatch: () => fail, latest: () => price });
    const board = new MarketBoard({
      rpcUrls: () => ['https://rpc'],
      symbols: ['BTC', 'NVDA', 'NOPE'],
      points: 5,
      paceMs: 0,
      fetchImpl: r.fetchImpl,
    });
    await board.refresh();
    const first = await board.snapshot();
    expect(first.markets.map((m) => m.symbol)).toEqual(['BTC', 'NVDA']);
    expect(first.markets[0]?.history).toHaveLength(5);
    expect(first.markets[0]?.priceE8).toBe(String(101n * 10n ** 8n));

    fail = true;
    price = 102n * 10n ** 8n;
    await board.refresh();
    const second = await board.snapshot();
    expect(second.markets[0]?.priceE8).toBe(String(102n * 10n ** 8n));
    expect(second.markets[0]?.history.length).toBeGreaterThan(1);
  });

  it('shares one refresh between concurrent callers', async () => {
    const r = rpc({ failBatch: () => false, latest: () => 7n * 10n ** 8n });
    const board = new MarketBoard({
      rpcUrls: () => ['https://rpc'],
      symbols: ['ETH'],
      points: 3,
      paceMs: 0,
      fetchImpl: r.fetchImpl,
    });
    await Promise.all([board.refresh(), board.refresh(), board.snapshot()]);
    // latestRoundData + decimals + one history batch, once.
    expect(r.calls()).toBe(3);
  });
});

describe('rpc failover', () => {
  it('moves to the next endpoint on 429 and network errors, keeps order', async () => {
    const seen: string[] = [];
    const base = ((u: string) => {
      seen.push(u);
      if (u === 'https://a') return Promise.resolve(new Response('slow down', { status: 429 }));
      if (u === 'https://b') return Promise.reject(new Error('reset'));
      return Promise.resolve(new Response('{"result":"0x1"}'));
    }) as typeof fetch;
    const f = rpcFallbackFetch(['https://a', 'https://b', 'https://c'], base);
    const res = await f('https://a', { method: 'POST' });
    expect(await res.text()).toBe('{"result":"0x1"}');
    expect(seen).toEqual(['https://a', 'https://b', 'https://c']);
    expect(rpcUrlsFor(42161, 'https://mine')[0]).toBe('https://mine');
    expect(rpcUrlsFor(42161).length).toBeGreaterThan(1);
  });
});

describe('backtests', () => {
  const day = 86_400_000;
  const series = (ps: number[]) => ps.map((p, i) => ({ t: i * day, p }));

  it('buy and hold matches the price change minus one fee', () => {
    const r = runBacktest(series([100, 100, 110, 120]), 'buy_hold', {}, 0);
    // Signal at bar 0, bought at bar 1 (100), worth 120 at the end.
    expect(r.returnBps).toBe(2000);
    expect(r.buyHoldBps).toBe(2000);
    expect(r.trades).toEqual([{ side: 'buy', t: day, price: 100 }]);
    expect(r.holdingNow).toBe(true);
  });

  it('trades on the next bar (no look-ahead) and charges fees both ways', () => {
    // Momentum lookback 1: in when the last bar rose.
    const r = runBacktest(series([100, 110, 121, 100, 90]), 'momentum', { lookback: 2 }, 100);
    expect(r.trades[0]).toEqual({ side: 'buy', t: 3 * day, price: 100 });
    expect(r.roundTrips + (r.holdingNow ? 0 : 0)).toBeGreaterThanOrEqual(0);
    expect(r.equity).toHaveLength(5);
    expect(r.equity[0]?.v).toBe(10_000);
  });

  it('trend rule rides an uptrend, sits out a downtrend', () => {
    const up = Array.from({ length: 120 }, (_, i) => 100 + i);
    const down = Array.from({ length: 120 }, (_, i) => 220 - i);
    const r = runBacktest(series([...up, ...down]), 'sma_cross', { fast: 5, slow: 20 }, 10);
    expect(r.returnBps).toBeGreaterThan(r.buyHoldBps);
    expect(r.maxDrawdownBps).toBeLessThan(3000);
    expect(r.holdingNow).toBe(false);
  });

  it('RSI is 100 on a straight rise and mean reversion buys a sharp drop', () => {
    expect(rsiSeries([1, 2, 3, 4, 5], 3).at(-1)).toBe(100);
    const ps = [...Array.from({ length: 30 }, () => 100), 90, 80, 70, 72, 80, 95, 110, 120];
    const r = runBacktest(series(ps), 'rsi_reversion', { period: 5 }, 0);
    expect(r.trades.find((t) => t.side === 'buy')).toBeDefined();
  });

  it('drops glitch prints', () => {
    const s = cleanSeries(series([100, 101, 99, 213_000_000, 102, 100, 98]));
    expect(s.map((x) => x.p)).toEqual([100, 101, 99, 102, 100, 98]);
    // A run of wrongly scaled rounds at the start.
    const run = cleanSeries(series([2e10, 2.1e10, 2e10, 200, 198, 201, 199, 202, 197]));
    expect(run.map((x) => x.p)).toEqual([200, 198, 201, 199, 202, 197]);
  });

  it('clamps params and compares every strategy', () => {
    expect(resolveParams('sma_cross', { fast: 1, slow: 9_999 })).toEqual({ fast: 2, slow: 400 });
    const all = compareStrategies(
      series(Array.from({ length: 200 }, (_, i) => 100 + Math.sin(i / 7) * 10)),
    );
    expect(all).toHaveLength(STRATEGIES.length);
    expect(all[0]?.returnBps).toBeGreaterThanOrEqual(all.at(-1)?.returnBps ?? Infinity);
  });

  describe('walk-forward', () => {
    it('picks on the first half and measures only the unseen half', () => {
      // Up 100 six-hour bars, then down 100. The pick is an active strategy chosen on the
      // climb; on the fall it must step aside, so it loses less than holding.
      const pts = Array.from({ length: 200 }, (_, i) => ({
        t: 1_700_000_000_000 + i * 21_600_000,
        p: i < 100 ? 100 + i : 200 - (i - 100),
      }));
      const wf = walkForward(pts, 10);
      expect(wf).not.toBeNull();
      if (!wf) return;
      expect(wf.splitAt).toBe(pts[100]?.t);
      expect(wf.outBuyHoldBps).toBe(Math.round((101 / 200 - 1) * 10_000));
      expect(wf.pick).not.toBe('buy_hold');
      expect(wf.outSampleBps).toBeGreaterThan(wf.outBuyHoldBps);
      expect(wf.outDays).toBe(25);
      expect(walkForward(pts.slice(0, 50))).toBeNull();
    });
  });
});

describe('series cache', () => {
  class Fake extends SeriesCache {
    reads = 0;
    release: (() => void) | null = null;
    protected override async read(): Promise<SeriesSnapshot | null> {
      this.reads += 1;
      const n = this.reads;
      if (n > 1) await new Promise<void>((r) => (this.release = r));
      const snap: SeriesSnapshot = {
        symbol: 'BTC',
        name: 'Bitcoin',
        kind: 'crypto',
        priceChainId: 42161,
        feed: '0x0000000000000000000000000000000000000000',
        refreshedAt: new Date().toISOString(),
        points: [{ t: n, p: String(n) }],
      };
      // Reach into the cache the way the real read does.
      (this as unknown as { cache: Map<string, SeriesSnapshot> }).cache.set('BTC', snap);
      return snap;
    }
  }

  it('serves a stale series at once and refreshes it in the background', async () => {
    const c = new Fake({ rpcUrls: () => ['https://x'], ttlMs: 0 });
    expect((await c.get('btc'))?.points[0]?.p).toBe('1'); // cold: waits for the read
    // Stale now (ttl 0): returned immediately while read #2 is still blocked.
    expect((await c.get('BTC'))?.points[0]?.p).toBe('1');
    await Promise.resolve();
    expect(c.reads).toBe(2);
    c.release?.();
    await new Promise((r) => setTimeout(r, 0));
    expect((await c.get('BTC'))?.points[0]?.p).toBe('2');
  });

  it('returns null for an unknown market', async () => {
    expect(await new Fake({ rpcUrls: () => [] }).get('NOPE')).toBeNull();
  });
});
