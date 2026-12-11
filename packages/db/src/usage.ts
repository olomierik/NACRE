/**
 * Spend and request counts over rolling windows, computed in SQL.
 *
 * Counted: outbound payments that are SETTLED or still AUTHORIZED (a reservation stays
 * counted until the agent reports the outcome, because it may already have signed).
 * FAILED, CANCELED and DENIED do not count.
 */
import { PERIOD_SECONDS, PERIODS, type UsageSnapshot } from '@aetherpay/core';
import type { PrismaClient } from './generated/prisma/client.js';

type Db = Pick<PrismaClient, '$queryRawUnsafe'>;

export interface UsageScope {
  projectId: string;
  /** Omit for the whole project (every agent combined). */
  agentId?: string;
  /** Count only payments created at or after this time (a vault's seal). */
  since?: Date;
}

/**
 * @param rateWindows extra window lengths (seconds) to count requests for (rate limits).
 */
export async function getUsage(
  db: Db,
  scope: UsageScope,
  rateWindows: readonly number[] = [],
  now: Date = new Date(),
): Promise<UsageSnapshot> {
  const nowS = now.getTime() / 1000;
  const cols: string[] = ['COALESCE(SUM("amountMicros"), 0)::text AS "total"'];
  const params: unknown[] = [scope.projectId];
  if (scope.agentId) params.push(scope.agentId);
  let sinceSql = '';
  if (scope.since) {
    params.push(scope.since);
    sinceSql = `AND "createdAt" >= $${String(params.length)}`;
  }

  for (const p of PERIODS) {
    params.push(new Date((nowS - PERIOD_SECONDS[p]) * 1000));
    cols.push(
      `COALESCE(SUM("amountMicros") FILTER (WHERE "createdAt" > $${String(params.length)}), 0)::text AS "${p}"`,
    );
  }
  const windows = [...new Set(rateWindows)];
  for (const w of windows) {
    params.push(new Date((nowS - w) * 1000));
    cols.push(
      `COUNT(*) FILTER (WHERE "createdAt" > $${String(params.length)})::int AS "n_${String(w)}"`,
    );
  }

  const sql = `SELECT ${cols.join(', ')} FROM "Payment"
    WHERE "projectId" = $1 ${scope.agentId ? 'AND "agentId" = $2' : ''}
      AND "direction" = 'OUTBOUND' AND "status" IN ('AUTHORIZED', 'SETTLED') ${sinceSql}`;
  const rows = await db.$queryRawUnsafe<Array<Record<string, string | number>>>(sql, ...params);
  const row = rows[0] ?? {};

  const spentMicros: UsageSnapshot['spentMicros'] = { total: BigInt(row.total ?? 0) };
  for (const p of PERIODS) spentMicros[p] = BigInt(row[p] ?? 0);
  const requestCounts: Record<number, number> = {};
  for (const w of windows) requestCounts[w] = Number(row[`n_${String(w)}`] ?? 0);
  return { spentMicros, requestCounts };
}
