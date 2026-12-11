/**
 * Trade vaults: an AI agent's trading account (stock tokens and major coins) with sealed
 * risk rules.
 *
 * Pure logic only (no I/O): rule schema, the ordered order checks with a readable trace,
 * paper-trading fills, mark-to-market and the halt rule. Prices come in as Chainlink
 * answers with 8 decimals (`priceE8`); quantities are 18-decimal token units, the same as
 * Robinhood Stock Tokens ("Each Stock Token is a standard ERC-20 contract with 18
 * decimals", https://docs.robinhood.com/chain/stock-tokens); paper coin positions use the
 * same 18-decimal units. Money is integer micro-USD.
 */
import { z } from 'zod';
import { formatUsd, parseUsd } from '../money.js';
import { usdAmountSchema } from '../policy/schema.js';
import { LooseningCollector, type Loosening } from './seal.js';

const QTY_DECIMALS = 18n;
const PRICE_DECIMALS = 8n;
const QTY_ONE = 10n ** QTY_DECIMALS;

export const tradeVaultRulesSchema = z
  .object({
    /** Session loss (realized + open positions marked to market) that halts buying. */
    maxSessionLoss: usdAmountSchema,
    /** Largest single buy. */
    maxOrder: usdAmountSchema,
    /** Total cost of everything held at once. */
    maxExposure: usdAmountSchema,
    /** Losing sells in a row before buying stops. 0 = off. */
    maxLosingStreak: z.number().int().min(0).max(100).default(0),
    /** Buys per session. 0 = off. */
    maxOrders: z.number().int().min(0).max(100_000).default(0),
    /** Wait after a losing sell before the next buy, in seconds. */
    cooldownAfterLossSec: z.number().int().min(0).max(86_400).default(0),
    /** Refuse prices older than this (the feed updates 24/5 in market hours). */
    maxPriceAgeSec: z.number().int().min(60).max(259_200).default(7_200),
    /** Only these symbols. Unset = every enabled market. */
    symbols: z
      .array(z.string().regex(/^[A-Z0-9.]{1,12}$/))
      .max(300)
      .optional(),
    /** Whether the agent may sell. The owner can always sell. */
    agentMaySell: z.boolean().default(true),
  })
  .strict();

export type TradeVaultRules = z.output<typeof tradeVaultRulesSchema>;
export type TradeVaultRulesInput = z.input<typeof tradeVaultRulesSchema>;

export function parseTradeVaultRules(input: unknown): TradeVaultRules {
  return tradeVaultRulesSchema.parse(input);
}

/** Every rule the change would loosen (empty = tightening only). */
export function tradeLoosenings(from: TradeVaultRules, to: TradeVaultRules): Loosening[] {
  const c = new LooseningCollector();
  c.max('maxSessionLoss', parseUsd(from.maxSessionLoss), parseUsd(to.maxSessionLoss));
  c.max('maxOrder', parseUsd(from.maxOrder), parseUsd(to.maxOrder));
  c.max('maxExposure', parseUsd(from.maxExposure), parseUsd(to.maxExposure));
  c.maxOrOff('maxLosingStreak', from.maxLosingStreak, to.maxLosingStreak);
  c.maxOrOff('maxOrders', from.maxOrders, to.maxOrders);
  c.min('cooldownAfterLossSec', from.cooldownAfterLossSec, to.cooldownAfterLossSec);
  c.max('maxPriceAgeSec', from.maxPriceAgeSec, to.maxPriceAgeSec);
  c.allowList('symbols', from.symbols, to.symbols);
  if (!from.agentMaySell && to.agentMaySell) c.add('agentMaySell', false, true);
  return c.items;
}

// ---------------------------------------------------------------------------
// Prices and quantities
// ---------------------------------------------------------------------------

export interface Quote {
  symbol: string;
  /** Chainlink answer, 8 decimals. */
  priceE8: bigint;
  /** When the feed last updated. */
  updatedAt: Date;
}

/** Token units (18 dp) bought with `micros` at `priceE8`, rounded down. */
export function qtyForMicros(micros: bigint, priceE8: bigint): bigint {
  if (priceE8 <= 0n) throw new Error('Price must be positive');
  return (micros * 10n ** (QTY_DECIMALS - 6n) * 10n ** PRICE_DECIMALS) / priceE8;
}

/** Value of `qty` token units at `priceE8`, in micros, rounded down. */
export function microsForQty(qty: bigint, priceE8: bigint): bigint {
  return (qty * priceE8) / 10n ** PRICE_DECIMALS / 10n ** (QTY_DECIMALS - 6n);
}

/** `priceE8` as micro-USD per share. */
export function priceMicros(priceE8: bigint): bigint {
  return priceE8 / 100n;
}

/** Shares with up to 6 decimals, for display. */
export function formatQty(qty: bigint): string {
  const whole = qty / QTY_ONE;
  const frac = ((qty % QTY_ONE) / 10n ** 12n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

// ---------------------------------------------------------------------------
// Account state
// ---------------------------------------------------------------------------

export interface Position {
  symbol: string;
  qty: bigint;
  /** What was paid for the shares still held. */
  costMicros: bigint;
}

export interface TradeAccount {
  cashMicros: bigint;
  positions: Position[];
  /** Realized profit (+) or loss (−) since the seal. */
  realizedMicros: bigint;
  ordersThisSession: number;
  losingStreak: number;
  lastLossAt: Date | null;
  halted: boolean;
  haltReason: string | null;
}

/** Open positions valued at `quotes` (positions without a quote are valued at cost). */
export function markToMarket(
  account: TradeAccount,
  quotes: ReadonlyMap<string, Quote>,
): { exposureMicros: bigint; valueMicros: bigint; unrealizedMicros: bigint } {
  let exposure = 0n;
  let value = 0n;
  for (const p of account.positions) {
    exposure += p.costMicros;
    const q = quotes.get(p.symbol);
    value += q ? microsForQty(p.qty, q.priceE8) : p.costMicros;
  }
  return { exposureMicros: exposure, valueMicros: value, unrealizedMicros: value - exposure };
}

/** Session loss as a positive number (0 when the session is up). */
export function sessionLoss(account: TradeAccount, unrealizedMicros: bigint): bigint {
  const net = account.realizedMicros + unrealizedMicros;
  return net < 0n ? -net : 0n;
}

// ---------------------------------------------------------------------------
// Order checks
// ---------------------------------------------------------------------------

export type Actor = 'agent' | 'owner';
export type Side = 'buy' | 'sell';

export interface OrderRequest {
  actor: Actor;
  side: Side;
  symbol: string;
  /** USD to spend (buy) or to sell at the current price (sell). */
  micros?: bigint;
  /** Sell the whole position. */
  all?: boolean;
}

export type CheckCode =
  | 'VAULT_NOT_SEALED'
  | 'SESSION_ENDED'
  | 'HALTED'
  | 'ORDER_COUNT'
  | 'SESSION_LOSS'
  | 'LOSING_STREAK'
  | 'COOLDOWN'
  | 'SYMBOL_NOT_ALLOWED'
  | 'NO_MARKET'
  | 'STALE_PRICE'
  | 'ORDER_SIZE'
  | 'EXPOSURE'
  | 'CASH'
  | 'NO_POSITION'
  | 'AGENT_CANNOT_SELL'
  | 'BAD_AMOUNT';

export interface Check {
  code: CheckCode;
  label: string;
  pass: boolean;
  detail: string;
}

export interface OrderContext {
  rules: TradeVaultRules;
  account: TradeAccount;
  phase: 'draft' | 'sealed' | 'ended';
  now: Date;
  /** Enabled markets (symbol → quote, or null when the feed could not be read). */
  quote: Quote | null;
  marketEnabled: boolean;
  /** Quotes for every held symbol, for the loss check. */
  quotes: ReadonlyMap<string, Quote>;
}

export type OrderOutcome =
  | { result: 'fill'; checks: Check[]; micros: bigint; qty: bigint }
  /** Refused: nothing changes. */
  | { result: 'refuse'; checks: Check[]; code: CheckCode; reason: string }
  /** The loss limit is reached: nothing is bought and the vault halts. */
  | { result: 'halt'; checks: Check[]; code: 'SESSION_LOSS'; reason: string };

/**
 * Runs an order through the checks in order and stops at the first failure.
 *
 * Buys face every rule once the vault is sealed, from the agent and the owner alike.
 * Owner sells face only "do you hold it, is there a price": the exit is never limited.
 */
export function evaluateOrder(ctx: OrderContext, order: OrderRequest): OrderOutcome {
  const checks: Check[] = [];
  const { rules, account, now, quote } = ctx;
  const stop = (code: CheckCode, label: string, detail: string): OrderOutcome => {
    checks.push({ code, label, pass: false, detail });
    return { result: 'refuse', checks, code, reason: detail };
  };
  const ok = (code: CheckCode, label: string, detail: string) => {
    checks.push({ code, label, pass: true, detail });
  };
  const sealed = ctx.phase === 'sealed';

  if (order.side === 'buy') {
    if (order.micros === undefined || order.micros <= 0n) {
      return stop('BAD_AMOUNT', 'Amount', 'A buy needs a positive USD amount');
    }
    // Buying happens only inside a sealed session, for the agent and the owner alike.
    if (ctx.phase === 'draft')
      return stop('VAULT_NOT_SEALED', 'Vault sealed', 'Buying starts once the vault is sealed');
    if (ctx.phase === 'ended')
      return stop('SESSION_ENDED', 'Session open', 'The session has ended');
    ok('VAULT_NOT_SEALED', 'Vault sealed', 'Sealed');
    ok('SESSION_ENDED', 'Session open', 'Open');
    if (sealed) {
      if (account.halted) {
        return stop(
          'HALTED',
          'Not halted',
          `Buying is halted until the session ends${account.haltReason ? `: ${account.haltReason}` : ''}`,
        );
      }
      ok('HALTED', 'Not halted', 'Trading');
      if (rules.maxOrders > 0 && account.ordersThisSession >= rules.maxOrders) {
        return stop(
          'ORDER_COUNT',
          'Buys this session',
          `${account.ordersThisSession} of ${rules.maxOrders} buys used`,
        );
      }
      ok(
        'ORDER_COUNT',
        'Buys this session',
        rules.maxOrders > 0 ? `${account.ordersThisSession} of ${rules.maxOrders}` : 'No limit',
      );

      const { unrealizedMicros } = markToMarket(account, ctx.quotes);
      const loss = sessionLoss(account, unrealizedMicros);
      const maxLoss = parseUsd(rules.maxSessionLoss);
      if (loss >= maxLoss) {
        const reason = `Session loss ${formatUsd(loss)} reached the ${formatUsd(maxLoss)} limit`;
        checks.push({ code: 'SESSION_LOSS', label: 'Session loss', pass: false, detail: reason });
        return { result: 'halt', checks, code: 'SESSION_LOSS', reason };
      }
      ok('SESSION_LOSS', 'Session loss', `${formatUsd(loss)} of ${formatUsd(maxLoss)}`);

      if (rules.maxLosingStreak > 0 && account.losingStreak >= rules.maxLosingStreak) {
        return stop(
          'LOSING_STREAK',
          'Losing streak',
          `${account.losingStreak} losing sells in a row (limit ${rules.maxLosingStreak})`,
        );
      }
      ok(
        'LOSING_STREAK',
        'Losing streak',
        `${account.losingStreak}${rules.maxLosingStreak ? ` of ${rules.maxLosingStreak}` : ''}`,
      );

      if (rules.cooldownAfterLossSec > 0 && account.lastLossAt) {
        const waited = Math.floor((now.getTime() - account.lastLossAt.getTime()) / 1000);
        if (waited < rules.cooldownAfterLossSec) {
          return stop(
            'COOLDOWN',
            'Cooldown after a loss',
            `Wait ${rules.cooldownAfterLossSec - waited}s more after the last losing sell`,
          );
        }
      }
      ok('COOLDOWN', 'Cooldown after a loss', 'Clear');

      if (rules.symbols && !rules.symbols.includes(order.symbol)) {
        return stop(
          'SYMBOL_NOT_ALLOWED',
          'Allowed stocks',
          `${order.symbol} is not on this vault's list`,
        );
      }
      ok(
        'SYMBOL_NOT_ALLOWED',
        'Allowed stocks',
        rules.symbols ? 'On the list' : 'Any listed stock',
      );
    }

    if (!ctx.marketEnabled || !quote) {
      return stop('NO_MARKET', 'Market and price', `${order.symbol} has no live price right now`);
    }
    ok(
      'NO_MARKET',
      'Market and price',
      `${order.symbol} at ${formatUsd(priceMicros(quote.priceE8))}`,
    );

    const age = Math.floor((now.getTime() - quote.updatedAt.getTime()) / 1000);
    if (age > rules.maxPriceAgeSec) {
      return stop(
        'STALE_PRICE',
        'Price age',
        `The price is ${age}s old (limit ${rules.maxPriceAgeSec}s)`,
      );
    }
    ok('STALE_PRICE', 'Price age', `${age}s`);

    if (sealed) {
      const maxOrder = parseUsd(rules.maxOrder);
      if (order.micros > maxOrder) {
        return stop(
          'ORDER_SIZE',
          'Order size',
          `${formatUsd(order.micros)} is above the ${formatUsd(maxOrder)} limit per buy`,
        );
      }
      ok('ORDER_SIZE', 'Order size', `${formatUsd(order.micros)} of ${formatUsd(maxOrder)}`);
      const exposure = account.positions.reduce((s, p) => s + p.costMicros, 0n);
      const maxExposure = parseUsd(rules.maxExposure);
      if (exposure + order.micros > maxExposure) {
        return stop(
          'EXPOSURE',
          'Total held',
          `Holdings would cost ${formatUsd(exposure + order.micros)}, above the ${formatUsd(maxExposure)} limit`,
        );
      }
      ok(
        'EXPOSURE',
        'Total held',
        `${formatUsd(exposure + order.micros)} of ${formatUsd(maxExposure)}`,
      );
    }

    if (order.micros > account.cashMicros) {
      return stop(
        'CASH',
        'Cash',
        `${formatUsd(order.micros)} is more than the ${formatUsd(account.cashMicros)} cash available`,
      );
    }
    ok('CASH', 'Cash', `${formatUsd(account.cashMicros)} available`);
    return {
      result: 'fill',
      checks,
      micros: order.micros,
      qty: qtyForMicros(order.micros, quote.priceE8),
    };
  }

  // --- sell ---
  if (order.actor === 'agent') {
    if (ctx.phase !== 'sealed')
      return stop(
        'VAULT_NOT_SEALED',
        'Vault sealed',
        'The agent can trade only while the vault is sealed',
      );
    ok('VAULT_NOT_SEALED', 'Vault sealed', 'Sealed');
    if (!rules.agentMaySell)
      return stop('AGENT_CANNOT_SELL', 'Agent may sell', 'This vault lets only the owner sell');
    ok('AGENT_CANNOT_SELL', 'Agent may sell', 'Yes');
  }
  const pos = account.positions.find((p) => p.symbol === order.symbol);
  if (!pos || pos.qty === 0n)
    return stop('NO_POSITION', 'Shares held', `No ${order.symbol} shares held`);
  ok('NO_POSITION', 'Shares held', formatQty(pos.qty));
  if (!quote)
    return stop('NO_MARKET', 'Market and price', `${order.symbol} has no price right now`);
  ok(
    'NO_MARKET',
    'Market and price',
    `${order.symbol} at ${formatUsd(priceMicros(quote.priceE8))}`,
  );
  if (order.actor === 'agent') {
    // A leaked agent key must not dump shares on a stale price; the owner's exit stays open.
    const age = Math.floor((now.getTime() - quote.updatedAt.getTime()) / 1000);
    if (age > rules.maxPriceAgeSec)
      return stop(
        'STALE_PRICE',
        'Price age',
        `The price is ${age}s old (limit ${rules.maxPriceAgeSec}s)`,
      );
    ok('STALE_PRICE', 'Price age', `${age}s`);
  }
  let qty: bigint;
  if (order.all) qty = pos.qty;
  else {
    if (order.micros === undefined || order.micros <= 0n)
      return stop('BAD_AMOUNT', 'Amount', 'A sell needs a positive USD amount or "all"');
    qty = qtyForMicros(order.micros, quote.priceE8);
    if (qty > pos.qty) qty = pos.qty;
  }
  return { result: 'fill', checks, micros: microsForQty(qty, quote.priceE8), qty };
}

/** The account after a fill. Pure: returns a new account and the realized P&L of a sell. */
export function applyFill(
  account: TradeAccount,
  order: { side: Side; symbol: string },
  fill: { micros: bigint; qty: bigint },
  now: Date,
  countsAsSessionOrder: boolean,
): { account: TradeAccount; realizedMicros: bigint } {
  const positions = account.positions.map((p) => ({ ...p }));
  let pos = positions.find((p) => p.symbol === order.symbol);
  if (order.side === 'buy') {
    if (!pos) {
      pos = { symbol: order.symbol, qty: 0n, costMicros: 0n };
      positions.push(pos);
    }
    pos.qty += fill.qty;
    pos.costMicros += fill.micros;
    return {
      account: {
        ...account,
        positions,
        cashMicros: account.cashMicros - fill.micros,
        ordersThisSession: account.ordersThisSession + (countsAsSessionOrder ? 1 : 0),
      },
      realizedMicros: 0n,
    };
  }
  if (!pos || pos.qty === 0n) throw new Error('No position to sell');
  // Cost of the shares sold, pro rata (rounded up so gains are never overstated).
  const cost =
    fill.qty === pos.qty ? pos.costMicros : (pos.costMicros * fill.qty + pos.qty - 1n) / pos.qty;
  const realized = fill.micros - cost;
  pos.qty -= fill.qty;
  pos.costMicros -= cost;
  const kept = positions.filter((p) => p.qty > 0n);
  const lost = realized < 0n;
  return {
    account: {
      ...account,
      positions: kept,
      cashMicros: account.cashMicros + fill.micros,
      realizedMicros: account.realizedMicros + realized,
      losingStreak: lost ? account.losingStreak + 1 : 0,
      lastLossAt: lost ? now : account.lastLossAt,
    },
    realizedMicros: realized,
  };
}

/** After a fill: should the vault halt? (loss limit reached with positions marked now). */
export function haltAfter(
  rules: TradeVaultRules,
  account: TradeAccount,
  quotes: ReadonlyMap<string, Quote>,
): string | null {
  const { unrealizedMicros } = markToMarket(account, quotes);
  const loss = sessionLoss(account, unrealizedMicros);
  const max = parseUsd(rules.maxSessionLoss);
  return loss >= max ? `Session loss ${formatUsd(loss)} reached the ${formatUsd(max)} limit` : null;
}

/** One filled order, as stored. */
export interface FillRecord {
  side: Side;
  symbol: string;
  micros: bigint;
  qty: bigint;
  countsAsOrder: boolean;
  createdAt: Date;
}

/**
 * The account rebuilt from the starting cash and the filled orders, oldest first.
 * Nothing about the account is stored: this replay is the only source of truth.
 */
export function replayAccount(
  startingCashMicros: bigint,
  fills: readonly FillRecord[],
  halt: { haltedAt: Date | null; haltReason: string | null },
): TradeAccount {
  let account: TradeAccount = {
    cashMicros: startingCashMicros,
    positions: [],
    realizedMicros: 0n,
    ordersThisSession: 0,
    losingStreak: 0,
    lastLossAt: null,
    halted: halt.haltedAt !== null,
    haltReason: halt.haltReason,
  };
  for (const f of fills) {
    account = applyFill(account, f, f, f.createdAt, f.countsAsOrder).account;
  }
  return account;
}
