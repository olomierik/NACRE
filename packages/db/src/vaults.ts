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
  PUBLIC_RPC_BY_CHAIN,
  readFeed,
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
import { Prisma, type PrismaClient } from './generated/prisma/client.js';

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

  rpcFor(chainId: number): string | undefined {
    return this.opts.rpcUrls?.[chainId] ?? PUBLIC_RPC_BY_CHAIN[chainId];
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
        ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}),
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
  kind: 'SPEND' | 'TRADE';
  rules: Prisma.JsonValue;
  sealedAt: Date | null;
  sealedUntil: Date | null;
  startingCashMicros: bigint;
  haltedAt: Date | null;
  haltReason: string | null;
}

async function loadFills(db: Db, vaultId: string): Promise<FillRecord[]> {
  const rows = await db.tradeOrder.findMany({
    where: { vaultId, result: 'FILLED' },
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

async function loadAccount(db: Db, v: VaultRow): Promise<TradeAccount> {
  return replayAccount(v.startingCashMicros, await loadFills(db, v.id), v);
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
}

export interface OrderResultView {
  status: 'filled' | 'refused' | 'halted' | 'preview';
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
  result: 'FILLED' | 'REFUSED' | 'HALTED';
  code: string | null;
  reason: string | null;
  micros: bigint | null;
  qty: string | null;
  priceE8: string | null;
  realizedMicros: bigint | null;
  checks: Prisma.JsonValue;
}): OrderResultView {
  const view: OrderResultView = {
    status: o.result === 'FILLED' ? 'filled' : o.result === 'HALTED' ? 'halted' : 'refused',
    orderId: o.id,
    checks: o.checks as unknown as Check[],
  };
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
  const heldBefore = replayAccount(
    vault.startingCashMicros,
    await loadFills(prisma, vault.id),
    vault,
  );
  const markets = await marketsFor(prisma, [symbol, ...heldBefore.positions.map((p) => p.symbol)]);
  const quotes = await prices.quotes(markets);
  const market = markets.find((m) => m.symbol === symbol);

  const run = async (tx: Db) => {
    if (!input.preview) {
      await tx.$queryRaw`SELECT id FROM "Vault" WHERE id = ${vault.id} FOR UPDATE`;
    }
    const v = (await tx.vault.findUniqueOrThrow({ where: { id: vault.id } })) as VaultRow;
    const rules = rulesOf(v);
    const account = await loadAccount(tx, v);
    const phase = vaultPhase(v, now);
    const outcome = evaluateOrder(
      {
        rules,
        account,
        phase,
        now,
        quote: quotes.get(symbol) ?? null,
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
    if (input.preview) {
      return {
        status: 'preview',
        wouldFill: outcome.result === 'fill',
        checks: outcome.checks,
        ...(outcome.result === 'fill' ? {} : { code: outcome.code, reason: outcome.reason }),
      } satisfies OrderResultView;
    }

    const quote = quotes.get(symbol);
    const base = {
      vaultId: v.id,
      actor: input.actor,
      side: input.side,
      symbol,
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

  if (input.preview) return run(prisma);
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

async function halt(tx: Db, vaultId: string, reason: string, actor: string, now: Date) {
  await tx.vault.update({ where: { id: vaultId }, data: { haltedAt: now, haltReason: reason } });
  await tx.vaultEvent.create({ data: { vaultId, actor, type: 'HALTED', data: { reason } } });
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
    phase: vaultPhase(vault, now),
    sealedUntil: vault.sealedUntil?.toISOString() ?? null,
    startingCashUsd: microsToDecimal(vault.startingCashMicros),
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
