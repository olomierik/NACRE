/**
 * What the platform's AI model may cost per day, across every project, the website and the API.
 * Each call reserves its highest possible cost first and settles to what it used, so parallel
 * calls cannot run past the budget.
 */
import type { PrismaClient } from './generated/prisma/client.js';

const DAY_MS = 86_400_000;
/** Any constant works; it only has to be the same for every budget check. */
const BUDGET_LOCK = 7_401_226;

/** USD per million tokens, which equals micro-USD per token (Anthropic list prices, 2026-11). */
const PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.5, output: 2.5 },
};
/** Other models (a refusal fallback, or a new one) count at the highest list price. */
const HIGHEST_PRICE = { input: 10, output: 50 };

export function modelCostMicros(model: string, inputTokens: number, outputTokens: number): bigint {
  const p = PRICES[model] ?? HIGHEST_PRICE;
  return BigInt(Math.ceil(inputTokens * p.input + outputTokens * p.output));
}

export interface ModelBudget {
  /** Sets money aside for a call. Null when the daily budget does not cover it. */
  reserve(maxMicros: bigint, paid: boolean): Promise<string | null>;
  /** Replaces the reservation with what the call used. */
  settle(id: string, usedMicros: bigint): Promise<void>;
}

export async function modelSpentMicros(
  db: Pick<PrismaClient, 'skillModelCall'>,
  now: Date = new Date(),
): Promise<bigint> {
  const r = await db.skillModelCall.aggregate({
    where: { createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
    _sum: { costMicros: true },
  });
  return r._sum.costMicros ?? 0n;
}

/**
 * A rolling 24-hour budget. Free tries and checks stop at half of it, so they can never use
 * up what paying buyers need.
 */
export function dailyModelBudget(prisma: PrismaClient, dailyMicros: bigint): ModelBudget {
  return {
    reserve: (maxMicros, paid) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BUDGET_LOCK})`;
        const since = new Date(Date.now() - DAY_MS);
        const sum = async (where: { paid?: boolean }) =>
          (
            await tx.skillModelCall.aggregate({
              where: { ...where, createdAt: { gte: since } },
              _sum: { costMicros: true },
            })
          )._sum.costMicros ?? 0n;
        if ((await sum({})) + maxMicros > dailyMicros) return null;
        if (!paid && (await sum({ paid: false })) + maxMicros > dailyMicros / 2n) return null;
        const row = await tx.skillModelCall.create({ data: { costMicros: maxMicros, paid } });
        return row.id;
      }),
    settle: async (id, usedMicros) => {
      await prisma.skillModelCall.updateMany({ where: { id }, data: { costMicros: usedMicros } });
    },
  };
}
