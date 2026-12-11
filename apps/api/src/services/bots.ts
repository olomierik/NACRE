/**
 * Trading bots: every few minutes, each sealed trade vault with an enabled bot reads its
 * strategy's signal on the market's real oracle history and, when the signal changes,
 * places a buy or a sell for the vault's agent. Bot orders go through exactly the same
 * sealed rules as any agent order. In LIVE mode they become swaps waiting for the agent's
 * signature (GET /v1/agent/vaults/:id/orders/pending).
 */
import { botConfigSchema, botWantsToHold, parseUsd, type SeriesCache } from '@aetherpay/core';
import {
  placeOrder,
  tradeVaultStatus,
  type LiveChain,
  type PrismaClient,
  type PriceSource,
} from '@aetherpay/db';
import type { Logger } from 'pino';

export interface BotDeps {
  prisma: PrismaClient;
  prices: PriceSource;
  series: SeriesCache;
  live: LiveChain;
  logger: Logger;
}

export async function runBotsOnce(d: BotDeps, now = new Date()): Promise<number> {
  const vaults = await d.prisma.vault.findMany({
    where: {
      kind: 'TRADE',
      sealedAt: { not: null },
      sealedUntil: { gt: now },
      haltedAt: null,
      NOT: { bot: { equals: null } },
    },
  });
  let placed = 0;
  for (const v of vaults) {
    const cfg = botConfigSchema.safeParse(v.bot);
    if (!cfg.success || !cfg.data.enabled) continue;
    const bot = cfg.data;
    try {
      const pending = await d.prisma.tradeOrder.count({
        where: { vaultId: v.id, result: 'PENDING', expiresAt: { gt: now } },
      });
      if (pending > 0) continue;
      const [snap, market] = await Promise.all([
        d.series.get(bot.symbol),
        d.prisma.market.findUnique({ where: { symbol: bot.symbol } }),
      ]);
      if (!snap || !market?.enabled) continue;
      const q = await d.prices.quote(market);
      const { hold, asOf } = botWantsToHold(
        bot,
        snap.points.map((x) => ({ t: x.t, p: Number(x.p) / 1e8 })),
        q ? { t: q.updatedAt.getTime(), p: Number(q.priceE8) / 1e8 } : undefined,
      );
      const status = await tradeVaultStatus(d.prisma, d.prices, v, now);
      const held = status.positions.some((p) => p.symbol === bot.symbol);
      if (hold === held) continue;
      const r = await placeOrder(d.prisma, d.prices, {
        vaultId: v.id,
        projectId: v.projectId,
        actor: 'agent',
        agentId: v.agentId,
        side: hold ? 'buy' : 'sell',
        symbol: bot.symbol,
        ...(hold ? { micros: parseUsd(bot.orderUsd) } : { all: true }),
        // One attempt per signal: the key changes only when a new oracle round arrives.
        idempotencyKey: `bot:${bot.strategy}:${hold ? 'buy' : 'sell'}:${String(asOf)}`,
        live: d.live,
        now,
      });
      placed++;
      d.logger.info(
        {
          vaultId: v.id,
          symbol: bot.symbol,
          side: hold ? 'buy' : 'sell',
          status: r.status,
          code: r.code,
        },
        'bot order',
      );
    } catch (err) {
      d.logger.warn(
        { vaultId: v.id, err: err instanceof Error ? err.message : String(err) },
        'bot failed',
      );
    }
  }
  return placed;
}

/** Runs the bots every `everyMs` (default 5 minutes), one pass at a time. */
export function startBots(d: BotDeps, everyMs = 300_000): { stop: () => void } {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runBotsOnce(d)
      .catch((err: unknown) => {
        d.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'bot pass failed');
      })
      .finally(() => {
        running = false;
      });
  };
  const t = setInterval(tick, everyMs);
  t.unref();
  setTimeout(tick, 120_000).unref();
  return {
    stop: () => {
      clearInterval(t);
    },
  };
}
