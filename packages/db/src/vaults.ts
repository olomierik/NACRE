/**
 * Trade vault persistence: prices, order placement and status. Shared by the API (agent
 * orders) and the dashboard (owner orders), so both go through exactly the same checks.
 *
 * The paper account is never stored: it is replayed from the vault's FILLED orders
 * (`replayAccount`). Orders are append-only; the vault row only carries the halt marker.
 */
import {
  applyFill,
  evaluateOrder,
  haltAfter,
  markToMarket,
  microsForQty,
  microsToDecimal,
  parseTradeVaultRules,
  readFeed,
  rpcFallbackFetch,
  rpcUrlsFor,
  replayAccount,
  sessionLoss,
  formatQty,
  parseUsd,
  priceMicros,
  vaultPhase,
  type Check,
  type FeedReading,
  type FillRecord,
  type Quote,
  type Side,
  type TradeAccount,
  type TradeVaultRules,
  type VaultPhase,
} from '@aetherpay/core';
import { enqueueEvent } from './events.js';
import { Prisma, type PrismaClient } from './generated/prisma/client.js';
import {
  fromTokenUnits,
  impliedPriceE8,
  isLiveSymbol,
  liveCash,
  LIVE_VENUES,
  venueFor,
  verifyVaultDeployment,
  LIVE_TOKENS,
  normalizeWallet,
  planLiveSwap,
  verifyLiveSwap,
  type LiveChain,
  type LiveSwapPlan,
  type TxRequest,
} from './live.js';

type Db = PrismaClient | Prisma.TransactionClient;

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

export interface PriceMarket {
  symbol: string;
  priceChainId: number;
  feed: string;
}

export interface PriceSourceOptions {
  /** RPC URL per chain id; defaults to the public endpoints. */
  rpcUrls?: Partial<Record<number, string>>;
  /** How long a reading is reused (ms). Default 15 s. */
  ttlMs?: number;
  fetchImpl?: typeof fetch;
}

/** Reads Chainlink feeds with a short cache, so a burst of orders makes one RPC call. */
export class PriceSource {
  private readonly cache = new Map<string, { at: number; value: Promise<FeedReading> }>();

  constructor(private readonly opts: PriceSourceOptions = {}) {}

  /** Endpoints for a chain, configured first, then the public fallbacks. */
  rpcUrls(chainId: number): string[] {
    return rpcUrlsFor(chainId, this.opts.rpcUrls?.[chainId]);
  }

  rpcFor(chainId: number): string | undefined {
    return this.rpcUrls(chainId)[0];
  }

  /** A fetch that fails over across this chain's endpoints. */
  fetchFor(chainId: number): typeof fetch {
    return rpcFallbackFetch(this.rpcUrls(chainId), this.opts.fetchImpl ?? fetch);
  }

  /** The latest price, or null when the feed cannot be read right now. */
  async quote(m: PriceMarket): Promise<Quote | null> {
    const rpcUrl = this.rpcFor(m.priceChainId);
    if (!rpcUrl) return null;
    const key = `${String(m.priceChainId)}:${m.feed.toLowerCase()}`;
    const ttl = this.opts.ttlMs ?? 15_000;
    let entry = this.cache.get(key);
    if (!entry || Date.now() - entry.at > ttl) {
      const value = readFeed(m.feed, {
        rpcUrl,
        timeoutMs: 4_000,
        retries: 1,
        fetchImpl: this.fetchFor(m.priceChainId),
      });
      entry = { at: Date.now(), value };
      this.cache.set(key, entry);
      value.catch(() => {
        if (this.cache.get(key)?.value === value) this.cache.delete(key);
      });
    }
    try {
      const r = await entry.value;
      return { symbol: m.symbol, priceE8: r.priceE8, updatedAt: r.updatedAt };
    } catch {
      return null;
    }
  }

  async quotes(ms: readonly PriceMarket[]): Promise<Map<string, Quote>> {
    const out = new Map<string, Quote>();
    const rs = await Promise.all(ms.map((m) => this.quote(m)));
    for (const q of rs) if (q) out.set(q.symbol, q);
    return out;
  }
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

export class VaultError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'VaultError';
  }
}

interface VaultRow {
  id: string;
  projectId: string;
  agentId: string;
  name?: string;
  kind: 'SPEND' | 'TRADE';
  rules: Prisma.JsonValue;
  sealedAt: Date | null;
  sealedUntil: Date | null;
  startingCashMicros: bigint;
  haltedAt: Date | null;
  haltReason: string | null;
  mode: 'PAPER' | 'LIVE';
  liveWallet: string | null;
  liveStartingCashMicros: bigint;
  liveSince: Date | null;
  liveContracts?: Prisma.JsonValue;
}

/** Registered on-chain vault contracts by chain id. */
export function vaultContracts(v: {
  liveContracts?: Prisma.JsonValue;
}): Record<number, `0x${string}`> {
  const out: Record<number, `0x${string}`> = {};
  const raw = v.liveContracts;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, a] of Object.entries(raw)) {
      const addr = typeof a === 'string' ? normalizeWallet(a) : null;
      if (addr && /^\d+$/.test(k)) out[Number(k)] = addr;
    }
  }
  return out;
}

type ModeRow = Pick<VaultRow, 'id' | 'mode' | 'liveSince'>;

/** The current book's fills: PAPER fills, or LIVE fills since LIVE was last turned on. */
async function loadFills(db: Db, v: ModeRow): Promise<FillRecord[]> {
  const rows = await db.tradeOrder.findMany({
    where: {
      vaultId: v.id,
      result: 'FILLED',
      mode: v.mode,
      ...(v.mode === 'LIVE' && v.liveSince ? { createdAt: { gte: v.liveSince } } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      side: true,
      symbol: true,
      micros: true,
      qty: true,
      countsAsOrder: true,
      createdAt: true,
    },
  });
  return rows.map((r) => ({
    side: r.side as Side,
    symbol: r.symbol,
    micros: r.micros ?? 0n,
    qty: BigInt(r.qty ?? '0'),
    countsAsOrder: r.countsAsOrder,
    createdAt: r.createdAt,
  }));
}

function startingCash(v: VaultRow): bigint {
  return v.mode === 'LIVE' ? v.liveStartingCashMicros : v.startingCashMicros;
}

async function loadAccount(db: Db, v: VaultRow): Promise<TradeAccount> {
  return replayAccount(startingCash(v), await loadFills(db, v), v);
}

function rulesOf(v: VaultRow): TradeVaultRules {
  try {
    return parseTradeVaultRules(v.rules);
  } catch {
    // Fail closed: a vault whose stored rules no longer validate cannot trade.
    throw new VaultError(409, 'This vault has invalid rules and cannot trade');
  }
}

async function marketsFor(db: Db, symbols: readonly string[]) {
  if (symbols.length === 0) return [];
  return db.market.findMany({ where: { symbol: { in: [...new Set(symbols)] } } });
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export interface PlaceOrderInput {
  vaultId: string;
  projectId: string;
  actor: 'agent' | 'owner';
  /** Required when actor is "agent": the vault must belong to this agent. */
  agentId?: string;
  /** User id for the vault history when the owner trades. */
  userId?: string;
  side: Side;
  symbol: string;
  micros?: bigint;
  all?: boolean;
  idempotencyKey?: string;
  /** Run the checks without placing the order. */
  preview?: boolean;
  now?: Date;
  /** Chain access for LIVE vaults (Arbitrum). Required to place LIVE orders. */
  live?: LiveChain;
}

export interface LiveOrderView {
  chainId: number;
  wallet: string;
  /** Sign and send these in order from `wallet`, then confirm the swap's hash. */
  transactions: TxRequest[];
  expiresAt: string;
  amountIn: string;
  amountOutMin: string;
  confirmPath: string;
  txHash?: string;
}

export interface OrderResultView {
  status: 'filled' | 'refused' | 'halted' | 'preview' | 'awaiting_signature' | 'expired';
  mode?: 'paper' | 'live';
  live?: LiveOrderView;
  /** Would the order fill (preview only). */
  wouldFill?: boolean;
  orderId?: string;
  code?: string;
  reason?: string;
  checks: Check[];
  fill?: { usd: string; shares: string; priceUsd: string; realizedUsd?: string };
}

function orderView(o: {
  id: string;
  vaultId: string;
  result: 'FILLED' | 'REFUSED' | 'HALTED' | 'PENDING' | 'EXPIRED';
  mode: 'PAPER' | 'LIVE';
  live: Prisma.JsonValue;
  txHash: string | null;
  expiresAt: Date | null;
  code: string | null;
  reason: string | null;
  micros: bigint | null;
  qty: string | null;
  priceE8: string | null;
  realizedMicros: bigint | null;
  checks: Prisma.JsonValue;
}): OrderResultView {
  const view: OrderResultView = {
    status:
      o.result === 'FILLED'
        ? 'filled'
        : o.result === 'HALTED'
          ? 'halted'
          : o.result === 'PENDING'
            ? 'awaiting_signature'
            : o.result === 'EXPIRED'
              ? 'expired'
              : 'refused',
    mode: o.mode === 'LIVE' ? 'live' : 'paper',
    orderId: o.id,
    checks: o.checks as unknown as Check[],
  };
  const plan = o.live as unknown as LiveSwapPlan | null;
  if (o.mode === 'LIVE' && plan) {
    view.live = {
      chainId: plan.chainId,
      wallet: plan.wallet,
      transactions: o.result === 'PENDING' ? plan.transactions : [],
      expiresAt: (o.expiresAt ?? new Date(plan.deadline * 1000)).toISOString(),
      amountIn: plan.amountIn,
      amountOutMin: plan.amountOutMin,
      confirmPath: `/v1/agent/vaults/${o.vaultId}/orders/${o.id}/confirm`,
      ...(o.txHash ? { txHash: o.txHash } : {}),
    };
  }
  if (o.code) view.code = o.code;
  if (o.reason) view.reason = o.reason;
  if (o.result === 'FILLED' && o.micros !== null && o.qty && o.priceE8) {
    view.fill = {
      usd: microsToDecimal(o.micros),
      shares: formatQty(BigInt(o.qty)),
      priceUsd: microsToDecimal(priceMicros(BigInt(o.priceE8))),
      ...(o.realizedMicros === null ? {} : { realizedUsd: microsToDecimal(o.realizedMicros) }),
    };
  }
  return view;
}

/** Runs an order through the vault's checks and records it (unless `preview`). */
export async function placeOrder(
  prisma: PrismaClient,
  prices: PriceSource,
  input: PlaceOrderInput,
): Promise<OrderResultView> {
  const now = input.now ?? new Date();
  const symbol = input.symbol.toUpperCase();

  if (input.idempotencyKey && !input.preview) {
    const prior = await prisma.tradeOrder.findUnique({
      where: {
        vaultId_idempotencyKey: { vaultId: input.vaultId, idempotencyKey: input.idempotencyKey },
      },
    });
    if (prior) return orderView(prior);
  }

  const vault = await prisma.vault.findFirst({
    where: { id: input.vaultId, projectId: input.projectId },
  });
  if (!vault || (input.actor === 'agent' && vault.agentId !== input.agentId)) {
    throw new VaultError(404, 'Vault not found');
  }
  if (vault.kind !== 'TRADE') throw new VaultError(400, 'This is a spend vault; it does not trade');

  // Read prices before taking the lock: RPC calls must not hold the vault row.
  const heldBefore = await loadAccount(prisma, vault);
  const markets = await marketsFor(prisma, [symbol, ...heldBefore.positions.map((p) => p.symbol)]);
  const quotes = await prices.quotes(markets);
  const market = markets.find((m) => m.symbol === symbol);
  const quote = quotes.get(symbol);

  const evaluate = async (db: Db, lock: boolean) => {
    if (lock) await db.$queryRaw`SELECT id FROM "Vault" WHERE id = ${vault.id} FOR UPDATE`;
    const v = (await db.vault.findUniqueOrThrow({ where: { id: vault.id } })) as VaultRow;
    const rules = rulesOf(v);
    const account = await loadAccount(db, v);
    const phase = vaultPhase(v, now);
    const outcome = evaluateOrder(
      {
        rules,
        account,
        phase,
        now,
        quote: quote ?? null,
        marketEnabled: market?.enabled ?? false,
        quotes,
      },
      {
        actor: input.actor,
        side: input.side,
        symbol,
        ...(input.micros === undefined ? {} : { micros: input.micros }),
        ...(input.all ? { all: true } : {}),
      },
    );
    return { v, rules, account, phase, outcome };
  };

  const contractFor = (v: VaultRow, sym: string): { contract?: `0x${string}` } => {
    const venue = venueFor(sym);
    const c = venue ? vaultContracts(v)[venue.chainId] : undefined;
    return c ? { contract: c } : {};
  };

  const liveExtra = (v: VaultRow): Check[] => {
    if (v.mode !== 'LIVE') return [];
    return [
      isLiveSymbol(symbol)
        ? {
            code: 'NO_MARKET',
            label: 'Live venue',
            pass: true,
            detail: `${symbol} on Uniswap (${venueFor(symbol)?.name ?? 'Arbitrum'})`,
          }
        : {
            code: 'NO_MARKET',
            label: 'Live venue',
            pass: false,
            detail: `${symbol} cannot trade LIVE yet (live: ${Object.keys(LIVE_TOKENS).join(', ')})`,
          },
    ];
  };

  if (input.preview) {
    const e = await evaluate(prisma, false);
    const extra = liveExtra(e.v);
    const liveBlocked = extra.some((c) => !c.pass);
    return {
      status: 'preview',
      mode: e.v.mode === 'LIVE' ? 'live' : 'paper',
      wouldFill: e.outcome.result === 'fill' && !liveBlocked,
      checks: [...e.outcome.checks, ...extra],
      ...(e.outcome.result === 'fill'
        ? liveBlocked
          ? { code: 'LIVE_VENUE', reason: extra.find((c) => !c.pass)?.detail ?? '' }
          : {}
        : { code: e.outcome.code, reason: e.outcome.reason }),
    };
  }

  // LIVE: build the swap (RPC calls) before taking the lock, then re-check under it.
  let plan: LiveSwapPlan | null = null;
  let planRefusal: { code: string; reason: string; checks: Check[] } | null = null;
  if (vault.mode === 'LIVE') {
    const e = await evaluate(prisma, false);
    const extra = liveExtra(e.v);
    if (e.outcome.result === 'fill') {
      const blocked = extra.find((c) => !c.pass);
      if (blocked) {
        planRefusal = {
          code: 'LIVE_VENUE',
          reason: blocked.detail,
          checks: [...e.outcome.checks, ...extra],
        };
      } else if (!input.live || !e.v.liveWallet || !quote) {
        planRefusal = {
          code: 'LIVE_VENUE',
          reason: 'Live trading is not available right now',
          checks: [...e.outcome.checks, ...extra],
        };
      } else {
        const wallet = normalizeWallet(e.v.liveWallet);
        const r = wallet
          ? await planLiveSwap(input.live, {
              wallet,
              side: input.side,
              symbol,
              ...(input.side === 'buy' ? { micros: e.outcome.micros } : { qty18: e.outcome.qty }),
              oraclePriceE8: quote.priceE8,
              now,
              ...contractFor(e.v, symbol),
            })
          : ({ ok: false, code: 'LIVE_VENUE', reason: 'The vault wallet is invalid' } as const);
        const checks = [...e.outcome.checks, ...extra];
        if (r.ok) {
          plan = r.plan;
        } else {
          checks.push({ code: 'NO_MARKET', label: 'Swap route', pass: false, detail: r.reason });
          planRefusal = { code: r.code, reason: r.reason, checks };
        }
      }
    }
  }

  const run = async (tx: Db) => {
    const { v, rules, account, phase, outcome } = await evaluate(tx, true);
    const base = {
      vaultId: v.id,
      actor: input.actor,
      side: input.side,
      symbol,
      mode: v.mode,
      checks: outcome.checks as unknown as Prisma.InputJsonValue,
      idempotencyKey: input.idempotencyKey ?? null,
      ...(quote ? { priceE8: quote.priceE8.toString(), priceUpdatedAt: quote.updatedAt } : {}),
    };
    const actorLabel = input.actor === 'agent' ? `agent:${v.agentId}` : (input.userId ?? 'owner');

    if (outcome.result === 'refuse') {
      return orderView(
        await tx.tradeOrder.create({
          data: { ...base, result: 'REFUSED', code: outcome.code, reason: outcome.reason },
        }),
      );
    }
    if (outcome.result === 'halt') {
      const row = await tx.tradeOrder.create({
        data: { ...base, result: 'HALTED', code: outcome.code, reason: outcome.reason },
      });
      await halt(tx, v.id, outcome.reason, actorLabel, now);
      return orderView(row);
    }

    const countsAsOrder = input.side === 'buy' && phase === 'sealed';

    if (v.mode === 'LIVE') {
      const refuse = (code: string, reason: string, checks: Check[]) =>
        tx.tradeOrder
          .create({
            data: {
              ...base,
              checks: checks as unknown as Prisma.InputJsonValue,
              result: 'REFUSED',
              code,
              reason,
            },
          })
          .then(orderView);
      if (vault.mode !== 'LIVE' || (!plan && !planRefusal)) {
        return refuse(
          'STATE_CHANGED',
          'The vault changed mode while placing the order; try again',
          outcome.checks,
        );
      }
      if (planRefusal) return refuse(planRefusal.code, planRefusal.reason, planRefusal.checks);
      const p = plan as LiveSwapPlan;
      // One pending swap at a time, so limits always see the previous one's real fill.
      const pending = await tx.tradeOrder.findFirst({
        where: { vaultId: v.id, result: 'PENDING', expiresAt: { gt: now } },
        select: { id: true },
      });
      if (pending) {
        return refuse('PENDING_ORDER', `Order ${pending.id} is still waiting for its signed swap`, [
          ...outcome.checks,
          {
            code: 'ORDER_COUNT',
            label: 'One swap at a time',
            pass: false,
            detail: 'A swap is pending',
          },
        ]);
      }
      const sameAmount = input.side === 'buy' ? p.amountIn === outcome.micros.toString() : true;
      if (!sameAmount) {
        return refuse(
          'STATE_CHANGED',
          'The account changed while placing the order; try again',
          outcome.checks,
        );
      }
      const token = LIVE_TOKENS[symbol];
      const estMicros = input.side === 'buy' ? outcome.micros : BigInt(p.quotedOut);
      const estQty =
        input.side === 'buy' && token
          ? fromTokenUnits(BigInt(p.quotedOut), token.decimals)
          : outcome.qty;
      const checks: Check[] = [
        ...outcome.checks,
        ...liveExtra(v),
        {
          code: 'NO_MARKET',
          label: 'Swap route',
          pass: true,
          detail: `Uniswap fee tier ${p.fee / 10_000}%, at most ${LIVE_SLIPPAGE_TEXT} below the quote`,
        },
      ];
      const row = await tx.tradeOrder.create({
        data: {
          ...base,
          checks: checks as unknown as Prisma.InputJsonValue,
          result: 'PENDING',
          micros: estMicros,
          qty: estQty.toString(),
          countsAsOrder,
          live: p as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(p.deadline * 1000),
        },
      });
      await enqueueEvent(tx, v.projectId, 'order.pending_signature', {
        vaultId: v.id,
        vaultName: v.name ?? null,
        orderId: row.id,
        side: input.side,
        symbol,
        usd: (Number(estMicros) / 1e6).toFixed(2),
        expiresAt: new Date(p.deadline * 1000).toISOString(),
      });
      return orderView(row);
    }

    const after = applyFill(account, { side: input.side, symbol }, outcome, now, countsAsOrder);
    const row = await tx.tradeOrder.create({
      data: {
        ...base,
        result: 'FILLED',
        micros: outcome.micros,
        qty: outcome.qty.toString(),
        countsAsOrder,
        ...(input.side === 'sell' ? { realizedMicros: after.realizedMicros } : {}),
      },
    });
    if (phase === 'sealed' && !v.haltedAt) {
      const reason = haltAfter(rules, after.account, quotes);
      if (reason) await halt(tx, v.id, reason, 'system', now);
    }
    return orderView(row);
  };

  try {
    return await prisma.$transaction(run, { timeout: 10_000, maxWait: 5_000 });
  } catch (err) {
    // Two retries with one idempotency key raced: return the winner's result.
    if (
      input.idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const prior = await prisma.tradeOrder.findUnique({
        where: {
          vaultId_idempotencyKey: { vaultId: vault.id, idempotencyKey: input.idempotencyKey },
        },
      });
      if (prior) return orderView(prior);
    }
    throw err;
  }
}

const LIVE_SLIPPAGE_TEXT = '0.5%';

/**
 * Records a LIVE order's fill from its mined swap. The transaction must come from the
 * vault wallet, call the router with exactly the calldata this order built, and succeed;
 * the fill is what the token transfers actually moved.
 */
export async function confirmLiveOrder(
  prisma: PrismaClient,
  prices: PriceSource,
  live: LiveChain,
  input: {
    vaultId: string;
    projectId: string;
    orderId: string;
    txHash: string;
    /** When an agent confirms: the vault must be this agent's. */
    agentId?: string;
    now?: Date;
  },
): Promise<OrderResultView> {
  const now = input.now ?? new Date();
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash))
    throw new VaultError(400, 'txHash must be a 32-byte hex hash');
  const order = await prisma.tradeOrder.findFirst({
    where: { id: input.orderId, vaultId: input.vaultId, vault: { projectId: input.projectId } },
    include: { vault: { select: { agentId: true } } },
  });
  if (!order || (input.agentId && order.vault.agentId !== input.agentId)) {
    throw new VaultError(404, 'Order not found');
  }
  if (order.result === 'FILLED') return orderView(order);
  if (
    order.mode !== 'LIVE' ||
    !order.live ||
    (order.result !== 'PENDING' && order.result !== 'EXPIRED')
  ) {
    throw new VaultError(409, 'This order is not waiting for a swap');
  }
  const used = await prisma.tradeOrder.findUnique({
    where: { txHash: input.txHash.toLowerCase() },
  });
  if (used && used.id !== order.id)
    throw new VaultError(409, 'That transaction already confirmed another order');

  const plan = order.live as unknown as LiveSwapPlan;
  const check = await verifyLiveSwap(live, plan, input.txHash as `0x${string}`);
  if (!check.ok) {
    if (check.final && order.result === 'PENDING') {
      await prisma.tradeOrder.update({
        where: { id: order.id },
        data: { result: 'EXPIRED', code: 'SWAP_REJECTED', reason: check.reason },
      });
    }
    throw new VaultError(check.final ? 400 : 409, check.reason);
  }
  const token = LIVE_TOKENS[order.symbol];
  if (!token) throw new VaultError(409, 'Unknown live market');
  const buy = order.side === 'buy';
  const micros = buy ? check.amountIn : check.amountOut;
  const tokenUnits = buy ? check.amountOut : check.amountIn;
  let qty = fromTokenUnits(tokenUnits, token.decimals);

  const markets = await marketsFor(prisma, [order.symbol]);
  const quotes = await prices.quotes(markets);

  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Vault" WHERE id = ${order.vaultId} FOR UPDATE`;
      const v = (await tx.vault.findUniqueOrThrow({ where: { id: order.vaultId } })) as VaultRow;
      const current = await tx.tradeOrder.findUniqueOrThrow({ where: { id: order.id } });
      if (current.result === 'FILLED') return orderView(current);
      const account = await loadAccount(tx, v);
      if (!buy) {
        const held = account.positions.find((p) => p.symbol === order.symbol)?.qty ?? 0n;
        if (held === 0n)
          throw new VaultError(409, 'The vault holds no position to record this sell against');
        if (qty > held) qty = held;
      }
      const after = applyFill(
        account,
        { side: buy ? 'buy' : 'sell', symbol: order.symbol },
        { micros, qty },
        now,
        order.countsAsOrder,
      );
      const row = await tx.tradeOrder.update({
        where: { id: order.id },
        data: {
          result: 'FILLED',
          code: null,
          reason: null,
          micros,
          qty: qty.toString(),
          priceE8: impliedPriceE8(micros, tokenUnits, token.decimals).toString(),
          txHash: input.txHash.toLowerCase(),
          ...(buy ? {} : { realizedMicros: after.realizedMicros }),
        },
      });
      if (vaultPhase(v, now) === 'sealed' && !v.haltedAt) {
        const reason = haltAfter(rulesOf(v), after.account, quotes);
        if (reason) await halt(tx, v.id, reason, 'system', now);
      }
      return orderView(row);
    },
    { timeout: 10_000, maxWait: 5_000 },
  );
}

/**
 * Switches a trade vault between PAPER and LIVE (owner only). Going LIVE needs the agent's
 * wallet and a dollar budget it actually holds (USDC on Arbitrum + USDG on Robinhood Chain); each LIVE period starts a
 * fresh book. Going back to PAPER is always allowed (open LIVE tokens stay in the wallet).
 */
export async function setTradeMode(
  prisma: PrismaClient,
  live: LiveChain,
  input: {
    vaultId: string;
    projectId: string;
    userId: string;
    mode: 'PAPER' | 'LIVE';
    wallet?: string;
    budgetMicros?: bigint;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  const v = await prisma.vault.findFirst({
    where: { id: input.vaultId, projectId: input.projectId },
  });
  if (!v) throw new VaultError(404, 'Vault not found');
  if (v.kind !== 'TRADE') throw new VaultError(400, 'Only trading vaults have a mode');
  if (input.mode === v.mode) return;
  const pending = await prisma.tradeOrder.count({
    where: { vaultId: v.id, result: 'PENDING', expiresAt: { gt: now } },
  });
  if (pending > 0)
    throw new VaultError(409, 'A LIVE swap is still pending; wait for it to fill or expire');

  if (input.mode === 'PAPER') {
    await prisma.$transaction([
      prisma.vault.update({ where: { id: v.id }, data: { mode: 'PAPER' } }),
      prisma.vaultEvent.create({
        data: { vaultId: v.id, actor: input.userId, type: 'MODE_PAPER' },
      }),
    ]);
    return;
  }
  const wallet = normalizeWallet(input.wallet ?? '');
  if (!wallet)
    throw new VaultError(400, 'Enter the agent wallet address (0x…) that will sign swaps');
  const budget = input.budgetMicros ?? 0n;
  if (budget <= 0n) throw new VaultError(400, 'Enter the dollar budget for LIVE trading');
  const contracts = vaultContracts(v);
  let held: bigint;
  let parts: string;
  try {
    for (const [chainId, address] of Object.entries(contracts)) {
      const state = await live.readVault(Number(chainId), address);
      if (!state) throw new VaultError(409, 'Could not read the vault contract; try again');
      if (state.agent.toLowerCase() !== wallet.toLowerCase())
        throw new VaultError(
          400,
          `The vault contract ${address} lets ${state.agent} trade, not ${wallet}; change its agent first`,
        );
    }
    const cash = await liveCash(live, wallet, contracts);
    held = cash.totalMicros;
    parts = cash.byVenue
      .map(
        (c) =>
          `${microsToDecimal(c.micros)} ${c.venue.cashSymbol} on ${c.venue.name}${contracts[c.venue.chainId] ? ' (vault contract)' : ''}`,
      )
      .join(' + ');
  } catch (e) {
    if (e instanceof VaultError) throw e;
    throw new VaultError(409, 'Could not read the wallet balances; try again');
  }
  if (held < budget) {
    throw new VaultError(
      400,
      `The wallet holds ${parts}, less than the ${microsToDecimal(budget)} budget`,
    );
  }
  await prisma.$transaction([
    prisma.vault.update({
      where: { id: v.id },
      data: { mode: 'LIVE', liveWallet: wallet, liveStartingCashMicros: budget, liveSince: now },
    }),
    prisma.vaultEvent.create({
      data: {
        vaultId: v.id,
        actor: input.userId,
        type: 'MODE_LIVE',
        data: { wallet, budgetUsd: microsToDecimal(budget), walletUsd: microsToDecimal(held) },
      },
    }),
  ]);
}

/**
 * Registers (or with `txHash: null`, removes) the vault's on-chain AetherVault on a chain
 * (owner only). The deployment is checked on chain: unmodified AetherVault creation code, that
 * chain's Uniswap router and dollar token, and, once a LIVE wallet is set, that wallet as its
 * agent. From then on LIVE orders on that chain swap through the contract.
 */
export async function setVaultContract(
  prisma: PrismaClient,
  live: LiveChain,
  input: {
    vaultId: string;
    projectId: string;
    userId: string;
    chainId: number;
    txHash: string | null;
    now?: Date;
  },
): Promise<{ address: string | null }> {
  const now = input.now ?? new Date();
  const v = await prisma.vault.findFirst({
    where: { id: input.vaultId, projectId: input.projectId },
  });
  if (!v) throw new VaultError(404, 'Vault not found');
  if (v.kind !== 'TRADE') throw new VaultError(400, 'Only trading vaults trade on chain');
  if (!LIVE_VENUES[input.chainId]) throw new VaultError(400, 'No LIVE venue on that chain');
  const pending = await prisma.tradeOrder.count({
    where: { vaultId: v.id, result: 'PENDING', expiresAt: { gt: now } },
  });
  if (pending > 0)
    throw new VaultError(409, 'A LIVE swap is still pending; wait for it to fill or expire');
  const contracts = new Map(Object.entries(vaultContracts(v)));
  let address: `0x${string}` | null = null;
  if (input.txHash !== null) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash))
      throw new VaultError(400, 'txHash must be a 32-byte hex hash');
    const d = await verifyVaultDeployment(live, input.chainId, input.txHash as `0x${string}`);
    if (!d.ok) throw new VaultError(400, d.reason);
    if (v.liveWallet && d.state.agent.toLowerCase() !== v.liveWallet.toLowerCase())
      throw new VaultError(
        400,
        `The contract's agent is ${d.state.agent}, not this vault's LIVE wallet ${v.liveWallet}`,
      );
    address = d.address;
    contracts.set(String(input.chainId), address);
  } else {
    contracts.delete(String(input.chainId));
  }
  const json: Record<string, string> = Object.fromEntries(contracts);
  await prisma.$transaction([
    prisma.vault.update({
      where: { id: v.id },
      data: { liveContracts: Object.keys(json).length ? json : Prisma.DbNull },
    }),
    prisma.vaultEvent.create({
      data: {
        vaultId: v.id,
        actor: input.userId,
        type: address ? 'CONTRACT_SET' : 'CONTRACT_REMOVED',
        data: { chainId: input.chainId, address, txHash: input.txHash },
      },
    }),
  ]);
  return { address };
}

async function halt(tx: Db, vaultId: string, reason: string, actor: string, now: Date) {
  const v = await tx.vault.update({
    where: { id: vaultId },
    data: { haltedAt: now, haltReason: reason },
    select: { projectId: true, name: true, agentId: true },
  });
  await tx.vaultEvent.create({ data: { vaultId, actor, type: 'HALTED', data: { reason } } });
  await enqueueEvent(tx, v.projectId, 'vault.halted', {
    vaultId,
    vaultName: v.name,
    agentId: v.agentId,
    reason,
  });
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export interface PositionView {
  symbol: string;
  shares: string;
  costUsd: string;
  priceUsd: string | null;
  valueUsd: string;
  pnlUsd: string;
}

export interface TradeStatusView {
  mode: 'paper' | 'live';
  liveWallet: string | null;
  /** On-chain vault contracts: chain id -> address. */
  liveContracts: Record<number, string>;
  phase: VaultPhase;
  sealedUntil: string | null;
  startingCashUsd: string;
  cashUsd: string;
  equityUsd: string;
  realizedUsd: string;
  unrealizedUsd: string;
  sessionLossUsd: string;
  maxSessionLossUsd: string;
  buysThisSession: number;
  losingStreak: number;
  halted: boolean;
  haltReason: string | null;
  positions: PositionView[];
}

/** The account valued at live prices (positions without a price are shown at cost). */
export async function tradeVaultStatus(
  prisma: PrismaClient,
  prices: PriceSource,
  vault: VaultRow,
  now: Date = new Date(),
): Promise<TradeStatusView> {
  const rules = rulesOf(vault);
  const account = await loadAccount(prisma, vault);
  const quotes = await prices.quotes(
    await marketsFor(
      prisma,
      account.positions.map((p) => p.symbol),
    ),
  );
  const { valueMicros, unrealizedMicros } = markToMarket(account, quotes);
  return {
    mode: vault.mode === 'LIVE' ? 'live' : 'paper',
    liveWallet: vault.liveWallet,
    liveContracts: vaultContracts(vault),
    phase: vaultPhase(vault, now),
    sealedUntil: vault.sealedUntil?.toISOString() ?? null,
    startingCashUsd: microsToDecimal(startingCash(vault)),
    cashUsd: microsToDecimal(account.cashMicros),
    equityUsd: microsToDecimal(account.cashMicros + valueMicros),
    realizedUsd: microsToDecimal(account.realizedMicros),
    unrealizedUsd: microsToDecimal(unrealizedMicros),
    sessionLossUsd: microsToDecimal(sessionLoss(account, unrealizedMicros)),
    maxSessionLossUsd: microsToDecimal(parseUsd(rules.maxSessionLoss)),
    buysThisSession: account.ordersThisSession,
    losingStreak: account.losingStreak,
    halted: account.halted,
    haltReason: account.haltReason,
    positions: account.positions.map((p) => {
      const q = quotes.get(p.symbol);
      const value = q ? microsForQty(p.qty, q.priceE8) : p.costMicros;
      return {
        symbol: p.symbol,
        shares: formatQty(p.qty),
        costUsd: microsToDecimal(p.costMicros),
        priceUsd: q ? microsToDecimal(priceMicros(q.priceE8)) : null,
        valueUsd: microsToDecimal(value),
        pnlUsd: microsToDecimal(value - p.costMicros),
      };
    }),
  };
}
