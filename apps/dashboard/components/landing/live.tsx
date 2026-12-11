import { Arena } from '@/components/landing/arena';
import { fallbackPrice, formatPrice, landingQuotes, type LandingQuote } from '@/lib/landing';

function Ticker({ quotes }: { quotes: LandingQuote[] }) {
  const live = quotes.filter((q) => q.price !== null);
  if (live.length === 0) return null;
  const items = [...live, ...live];
  return (
    <div className="relative overflow-hidden border-y border-[var(--l-line)] bg-black/30 py-2">
      <div className="marquee gap-8 pr-8">
        {items.map((q, i) => (
          <span
            key={`${q.symbol}-${String(i)}`}
            className="flex shrink-0 items-center gap-2 font-mono text-xs"
          >
            <span
              className={q.kind === 'crypto' ? 'text-[var(--l-amber)]' : 'text-[var(--l-cyan)]'}
            >
              {q.symbol}
            </span>
            <span className="tabular-nums text-[var(--l-text)]">{formatPrice(q.price ?? 0)}</span>
          </span>
        ))}
      </div>
      <span className="hud-label absolute top-1/2 right-0 -translate-y-1/2 bg-[var(--l-bg)] px-3">
        Chainlink · live
      </span>
    </div>
  );
}

/** Server-rendered: reads live prices (capped wait), then hands them to the ticker and arena. */
export async function LiveTicker() {
  return <Ticker quotes={await landingQuotes()} />;
}

export async function LiveArena() {
  const quotes = await landingQuotes();
  return (
    <Arena
      markets={quotes.map((q) => ({
        symbol: q.symbol,
        price: q.price ?? fallbackPrice(q.symbol),
        live: q.price !== null,
      }))}
    />
  );
}
