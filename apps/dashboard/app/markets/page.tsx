import { MARKET_SEEDS, PRICE_CHAINS, marketLogo } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { AppShell } from '@/components/app-shell';
import { AssetIcon } from '@/components/asset-icon';
import { LiveTicker, MarketBoard } from '@/components/landing/live';

export const metadata: Metadata = { title: 'Live markets' };
export const revalidate = 60;

export default function Markets() {
  const coins = MARKET_SEEDS.filter((m) => m.kind === 'crypto');
  const stocks = MARKET_SEEDS.filter((m) => m.kind === 'stock');
  return (
    <AppShell>
      <div className="landing min-h-screen">
        <Suspense fallback={<div className="h-9 border-b border-[var(--l-line)]" />}>
          <LiveTicker />
        </Suspense>
        <main className="mx-auto max-w-7xl px-6 py-10">
          <p className="hud-label">Live markets</p>
          <h1 className="mt-2 text-3xl font-semibold">Oracle prices, read on chain</h1>
          <p className="mt-2 max-w-2xl text-[var(--l-dim)]">
            Each card is a Chainlink feed’s last 24 updates. These are the exact prices trading
            vaults check orders against. Click any market for its chart and backtest.{' '}
            <Link
              href="/backtest"
              className="text-[var(--l-cyan)] underline-offset-2 hover:underline"
            >
              Backtest a strategy on them
            </Link>
            .
          </p>
          <div className="mt-8">
            <Suspense
              fallback={
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {Array.from({ length: 8 }, (_, i) => (
                    <div key={i} className="panel h-44 animate-pulse" />
                  ))}
                </div>
              }
            >
              <MarketBoard />
            </Suspense>
          </div>

          {[
            ['Coins', coins],
            ['Stock tokens', stocks],
          ].map(([title, list]) => (
            <section key={title as string} className="mt-12">
              <h2 className="text-xl font-semibold">{title as string}</h2>
              <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {(list as typeof MARKET_SEEDS).map((m) => {
                  const chain = PRICE_CHAINS[m.priceChainId];
                  return (
                    <li
                      key={m.symbol}
                      className="panel flex items-center gap-3 px-4 py-3 transition-colors hover:border-[var(--l-cyan)]"
                    >
                      <Link
                        href={`/backtest?symbol=${m.symbol}`}
                        title={`Chart and backtest ${m.symbol}`}
                        className="flex min-w-0 flex-1 items-center gap-3"
                      >
                        <AssetIcon src={marketLogo(m.symbol)} symbol={m.symbol} size={28} />
                        <div className="min-w-0 flex-1">
                          <p className="font-mono text-sm font-semibold">{m.symbol}</p>
                          <p className="truncate text-xs text-[var(--l-dim)]">{m.name}</p>
                        </div>
                        <span className="font-mono text-[10px] text-[var(--l-cyan)]">
                          Backtest →
                        </span>
                      </Link>
                      {chain ? (
                        <a
                          href={`${chain.explorer}/address/${m.feed}`}
                          target="_blank"
                          rel="noreferrer"
                          title={`Chainlink feed on ${chain.name}`}
                          className="flex items-center gap-1.5 text-xs text-[var(--l-dim)] hover:text-[var(--l-text)]"
                        >
                          <AssetIcon src={chain.logo} symbol={chain.name} size={16} />
                          feed
                        </a>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </main>
      </div>
    </AppShell>
  );
}
