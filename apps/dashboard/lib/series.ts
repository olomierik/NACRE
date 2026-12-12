import 'server-only';
import type { SeriesSnapshot } from '@aetherpay/core';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.ericacfo.com';

/** ~180 days of a market's real oracle rounds, from our API (cached there for an hour). */
export async function marketSeries(symbol: string): Promise<SeriesSnapshot | null> {
  try {
    const res = await fetch(`${API_URL}/v1/public/series/${encodeURIComponent(symbol)}`, {
      // Short: the page must render inside the host's function limit (~10 s). A market
      // that is slow right now is left out of this render rather than failing the page.
      signal: AbortSignal.timeout(8_000),
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    return (await res.json()) as SeriesSnapshot;
  } catch {
    return null;
  }
}

/** Series as plain numbers for the backtester (display/analytics only, not money). */
export function toPricePoints(s: SeriesSnapshot) {
  return s.points.map((x) => ({ t: x.t, p: Number(x.p) / 1e8 }));
}
