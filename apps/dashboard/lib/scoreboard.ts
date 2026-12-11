import { FEATURED_SYMBOLS, walkForward, type WalkForwardResult } from '@aetherpay/core';
import { marketSeries, toPricePoints } from '@/lib/series';

export interface ScoreRow {
  symbol: string;
  wf: WalkForwardResult;
}

/**
 * Walk-forward result for every featured market, from the API's cached oracle histories.
 * Markets whose history is too short are left out.
 */
export async function walkForwardBoard(feeBps = 10): Promise<{
  rows: ScoreRow[];
  points: Map<string, { t: number; p: number }[]>;
}> {
  const points = new Map<string, { t: number; p: number }[]>();
  const all: ScoreRow[][] = await Promise.all(
    FEATURED_SYMBOLS.map(async (symbol) => {
      const snap = await marketSeries(symbol);
      const pts = snap ? toPricePoints(snap) : [];
      points.set(symbol, pts);
      const wf = walkForward(pts, feeBps);
      return wf ? [{ symbol, wf }] : [];
    }),
  );
  return { rows: all.flat(), points };
}

export const edgeBps = (r: ScoreRow) => r.wf.outSampleBps - r.wf.outBuyHoldBps;
