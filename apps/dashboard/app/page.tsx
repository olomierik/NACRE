import { CandlestickChart, Lock, Play } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { auth } from '@/auth';
import { AppShell } from '@/components/app-shell';
import { ConnectWallet } from '@/components/connect-wallet';
import { LiveTicker, MarketBoard, OracleReadout } from '@/components/landing/live';

const STEPS = [
  {
    icon: CandlestickChart,
    title: 'Pick a market',
    body: 'Backtest six strategies on real Chainlink prices. No sign-up needed.',
  },
  {
    icon: Lock,
    title: 'Lock the limits',
    body: 'Budget, loss limit, order size. Sealed for the time you choose: they can only get stricter.',
  },
  {
    icon: Play,
    title: 'Let it run',
    body: 'Paper money first. Go LIVE with your own wallet when you are ready.',
  },
];

const btn =
  'inline-flex items-center justify-center rounded-lg px-5 py-2.5 text-sm font-medium transition-colors';
const primary = `${btn} gap-2 bg-[var(--l-cyan)] font-semibold text-[#04060c] shadow-[0_0_30px_-6px_var(--l-cyan)] hover:bg-white`;
const secondary = `${btn} border border-[var(--l-line)] text-[var(--l-text)] hover:border-[var(--l-cyan)]`;

function BoardSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="panel h-44 animate-pulse" />
      ))}
    </div>
  );
}

export default async function Home() {
  const session = await auth();
  const signedIn = Boolean(session?.user.id);

  return (
    <AppShell>
      <div className="landing relative min-h-screen overflow-x-hidden">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[900px]">
          <div className="glow absolute inset-0" />
          <div className="grid-bg absolute inset-0" />
          <div className="scanline absolute inset-x-0 top-0" />
        </div>

        <header className="relative z-10 mx-auto flex max-w-7xl items-center justify-end gap-6 px-6 py-5 text-sm text-[var(--l-dim)]">
          <Link href="/markets" className="hover:text-[var(--l-text)]">
            Markets
          </Link>
          <Link href="/services" className="hover:text-[var(--l-text)]">
            Marketplace
          </Link>
          <Link href="/developers" className="hover:text-[var(--l-text)]">
            Developers
          </Link>
          <Link href="/pricing" className="hover:text-[var(--l-text)]">
            Pricing
          </Link>
        </header>

        <main className="relative z-10">
          <section className="mx-auto grid max-w-7xl items-center gap-12 px-6 pt-10 pb-14 lg:grid-cols-[1.05fr_0.95fr]">
            <div>
              <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight sm:text-6xl">
                <span className="grad-text">Your AI agent trades.</span>
                <br />
                You set the limits.
              </h1>
              <p className="mt-6 max-w-lg text-lg text-[var(--l-dim)]">
                Lock a budget and a loss limit, then let an agent trade stocks and coins at live
                prices. Nothing can loosen the limits until the time is up.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                {signedIn ? (
                  <Link href="/projects" className={primary}>
                    Open your desk
                  </Link>
                ) : (
                  <ConnectWallet label="Start with your wallet" className={primary} />
                )}
                <Link href="/backtest" className={secondary}>
                  Try a backtest, no sign-up
                </Link>
              </div>
              <p className="mt-4 text-xs text-[var(--l-dim)]">
                Paper money by default. Your keys never leave your wallet.
              </p>
            </div>
            <Suspense fallback={<div className="panel h-[365px] animate-pulse" />}>
              <OracleReadout />
            </Suspense>
          </section>

          <Suspense fallback={<div className="h-9 border-y border-[var(--l-line)]" />}>
            <LiveTicker />
          </Suspense>

          <section className="mx-auto max-w-7xl px-6 pt-16">
            <div className="mb-6 flex items-end justify-between gap-4">
              <h2 className="text-2xl font-semibold">Live prices</h2>
              <Link href="/markets" className="text-sm text-[var(--l-cyan)] hover:underline">
                All markets →
              </Link>
            </div>
            <Suspense fallback={<BoardSkeleton />}>
              <MarketBoard limit={4} />
            </Suspense>
          </section>

          <section className="mx-auto max-w-7xl px-6 py-20">
            <h2 className="text-2xl font-semibold">Three steps</h2>
            <ol className="mt-8 grid gap-5 md:grid-cols-3">
              {STEPS.map((s, i) => (
                <li key={s.title} className="panel p-6">
                  <p className="flex items-center gap-3">
                    <span className="font-mono text-sm text-[var(--l-dim)]">{i + 1}</span>
                    <s.icon className="size-5 text-[var(--l-cyan)]" aria-hidden />
                  </p>
                  <h3 className="mt-4 font-medium">{s.title}</h3>
                  <p className="mt-2 text-sm text-[var(--l-dim)]">{s.body}</p>
                </li>
              ))}
            </ol>
          </section>

          <section
            id="agents"
            className="mx-auto grid max-w-7xl scroll-mt-6 items-center gap-10 px-6 pb-20 lg:grid-cols-2"
          >
            <div>
              <h2 className="text-2xl font-semibold">Plug in your agent</h2>
              <p className="mt-3 max-w-md text-[var(--l-dim)]">
                Claude, Cursor or Codex can read prices, run backtests and find pay-per-call APIs
                with no key. Add an agent key from your desk to trade inside your sealed limits.
              </p>
            </div>
            <pre className="panel overflow-x-auto p-6 font-mono text-sm leading-relaxed">
              <span className="text-[var(--l-cyan)]">claude mcp add</span> --transport http \{'\n'}
              {'  '}aetherpay https://api.ericacfo.com/mcp{'\n\n'}
              <span className="text-[var(--l-violet)]">&gt;</span> backtest TSLA and show me
              {'\n'}
              {'  '}the best strategy
            </pre>
          </section>
        </main>

        <footer className="relative z-10 border-t border-[var(--l-line)]">
          <div className="mx-auto max-w-7xl px-6 py-8 text-xs text-[var(--l-dim)]">
            <p>
              Prices are live Chainlink answers read on chain. LIVE mode makes real Uniswap swaps
              (coins on Arbitrum, stock tokens on Robinhood Chain) signed by your own wallet;
              AetherPay never holds funds or keys. Stock tokens are not available to US persons.
              Backtests use past prices and do not predict future results. Not investment advice.
            </p>
            <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
              {[
                ['/leaderboard', 'Leaderboard'],
                ['/stats', 'Stats'],
                ['/status', 'Status'],
                ['/terms', 'Terms'],
                ['/risk', 'Risk notice'],
              ].map(([href, label]) => (
                <Link key={href} href={href ?? '/'} className="hover:text-[var(--l-text)]">
                  {label}
                </Link>
              ))}
            </p>
            <p className="mt-2 font-mono">© {new Date().getFullYear()} AETHERPAY</p>
          </div>
        </footer>
      </div>
    </AppShell>
  );
}
