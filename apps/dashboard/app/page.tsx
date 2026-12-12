import { PRICE_CHAINS, MARKET_SEEDS, marketLogo } from '@aetherpay/core';
import {
  BadgeCheck,
  CandlestickChart,
  History,
  Lock,
  Plug,
  Receipt,
  ShieldAlert,
  Timer,
} from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { auth } from '@/auth';
import { AppShell } from '@/components/app-shell';
import { AssetIcon } from '@/components/asset-icon';
import { ConnectWallet } from '@/components/connect-wallet';
import {
  LiveTicker,
  MarketBoard,
  OracleReadout,
  ScoreboardTeaser,
  StatsStrip,
} from '@/components/landing/live';

const STEPS = [
  {
    n: '01',
    icon: History,
    title: 'Draft and replay',
    body: 'Write the limits, then replay your agent’s last 30 days against them: what would have passed, waited or been blocked.',
  },
  {
    n: '02',
    icon: Lock,
    title: 'Seal',
    body: 'Lock the rules for 1 hour to 30 days. From then on they only get stricter. No early unlock, for anyone.',
  },
  {
    n: '03',
    icon: ShieldAlert,
    title: 'Every request checked',
    body: 'Each payment or order runs through the rules on our server before anything is signed, with a full trace of why.',
  },
];

const btn =
  'inline-flex items-center justify-center rounded-lg px-5 py-2.5 text-sm font-medium transition-colors';

function BoardSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="panel h-44 animate-pulse" />
      ))}
    </div>
  );
}

export default async function Home() {
  const session = await auth();
  const signedIn = Boolean(session?.user.id);
  const stocks = MARKET_SEEDS.filter((m) => m.kind === 'stock');
  const coins = MARKET_SEEDS.filter((m) => m.kind === 'crypto');
  const chains = Object.values(PRICE_CHAINS);

  return (
    <AppShell>
      <div className="landing relative min-h-screen overflow-x-hidden">
        {/* Background: drifting grid, glow, scanline */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[900px]">
          <div className="glow absolute inset-0" />
          <div className="grid-bg absolute inset-0" />
          <div className="scanline absolute inset-x-0 top-0" />
        </div>

        <header className="relative z-10 mx-auto flex max-w-7xl items-center justify-end gap-6 px-6 py-5 text-sm text-[var(--l-dim)]">
          <a href="#live" className="hover:text-[var(--l-text)]">
            Live markets
          </a>
          <a href="#how" className="hover:text-[var(--l-text)]">
            How it works
          </a>
          <Link href="/backtest" className="hover:text-[var(--l-text)]">
            Backtest
          </Link>
        </header>

        <main className="relative z-10">
          <section className="mx-auto grid max-w-7xl items-center gap-12 px-6 pt-10 pb-14 lg:grid-cols-[1.05fr_0.95fr]">
            <div>
              <p className="hud-label flex items-center gap-2">
                <span className="inline-block size-1.5 rounded-full bg-[var(--l-cyan)]" />
                Sealed rules for AI agents that move money
              </p>
              <h1 className="mt-5 text-4xl leading-[1.05] font-semibold tracking-tight sm:text-6xl">
                <span className="grad-text">Limits your agent</span>
                <br />
                can’t talk its way out of.
              </h1>
              <p className="mt-6 max-w-xl text-lg text-[var(--l-dim)]">
                Lock an agent’s budget or trading limits for a set time. Until the seal ends,
                nothing loosens them: not the agent, not a prompt injection, not a leaked key, not
                you on a bad day.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                {signedIn ? (
                  <Link
                    href="/projects"
                    className={`${btn} gap-2 bg-[var(--l-cyan)] font-semibold text-[#04060c] shadow-[0_0_30px_-6px_var(--l-cyan)] hover:bg-white`}
                  >
                    Open your desk
                  </Link>
                ) : (
                  <>
                    <ConnectWallet
                      label="Connect wallet to start"
                      className={`${btn} gap-2 bg-[var(--l-cyan)] font-semibold text-[#04060c] shadow-[0_0_30px_-6px_var(--l-cyan)] hover:bg-white`}
                    />
                    <ConnectWallet
                      start="create"
                      label="Create a wallet"
                      className={`${btn} gap-2 border border-[var(--l-cyan)]/60 font-medium text-[var(--l-text)] hover:bg-[var(--l-cyan)]/10`}
                    />
                  </>
                )}
                <a
                  href="#live"
                  className={`${btn} border border-[var(--l-line)] text-[var(--l-text)] hover:border-[var(--l-violet)]`}
                >
                  See live markets
                </a>
              </div>
              <dl className="mt-10 grid max-w-lg grid-cols-3 gap-6">
                {[
                  [String(MARKET_SEEDS.length), 'markets'],
                  [String(chains.length), 'price chains'],
                  ['0', 'ways to unlock early'],
                ].map(([v, k]) => (
                  <div key={k}>
                    <dt className="hud-label">{k}</dt>
                    <dd className="mt-1 font-mono text-2xl text-[var(--l-text)]">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <Suspense fallback={<div className="panel h-[365px] animate-pulse" />}>
              <OracleReadout />
            </Suspense>
          </section>

          <Suspense fallback={<div className="h-9 border-y border-[var(--l-line)]" />}>
            <LiveTicker />
          </Suspense>

          <section id="live" className="mx-auto max-w-7xl scroll-mt-6 px-6 py-16">
            <div className="mb-6 max-w-2xl">
              <p className="hud-label">Live markets</p>
              <h2 className="mt-2 text-3xl font-semibold">The prices your agents trade at</h2>
              <p className="mt-2 text-[var(--l-dim)]">
                Every line is a feed’s real last oracle updates, read from Robinhood Chain and
                Arbitrum. Click a card to see the feed on Chainlink.
              </p>
            </div>
            <Suspense fallback={null}>
              <div className="mb-6">
                <StatsStrip />
              </div>
            </Suspense>
            <Suspense fallback={<BoardSkeleton />}>
              <MarketBoard />
            </Suspense>
          </section>

          <section className="border-y border-[var(--l-line)] bg-black/20">
            <div className="mx-auto grid max-w-7xl gap-6 px-6 py-16 md:grid-cols-2">
              <div className="panel p-7">
                <Receipt className="size-5 text-[var(--l-cyan)]" aria-hidden />
                <h2 className="mt-4 text-xl font-semibold">Spending vaults</h2>
                <p className="mt-1 text-sm text-[var(--l-dim)]">
                  For agents that pay for APIs, data and compute with USDC over x402.
                </p>
                <ul className="mt-5 space-y-2 text-sm">
                  {[
                    'Caps per payment, per hour, per day and for the whole seal',
                    'Only the sites and recipients you list',
                    'A person approves anything above your amount',
                    'Replay past payments before you seal',
                  ].map((t) => (
                    <li key={t} className="flex gap-2">
                      <span className="text-[var(--l-cyan)]">▸</span>
                      {t}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="panel p-7">
                <CandlestickChart className="size-5 text-[var(--l-violet)]" aria-hidden />
                <h2 className="mt-4 text-xl font-semibold">Trading vaults</h2>
                <p className="mt-1 text-sm text-[var(--l-dim)]">
                  For agents that trade tokenized stocks and major coins at live Chainlink prices.
                </p>
                <ul className="mt-5 space-y-2 text-sm">
                  {[
                    'A session loss limit that halts all buying, open losses included',
                    'Order size, total holdings and buys-per-session caps',
                    'Losing-streak stop and a cooldown after each losing sale',
                    'Stale prices refused; selling to get out is always allowed',
                    'Optional trading bot: a backtested strategy places the orders',
                  ].map((t) => (
                    <li key={t} className="flex gap-2">
                      <span className="text-[var(--l-violet)]">▸</span>
                      {t}
                    </li>
                  ))}
                </ul>
                <p className="mt-5 font-mono text-[11px] text-[var(--l-amber)]">
                  PAPER TO START · LIVE = REAL UNISWAP SWAPS SIGNED BY THE AGENT’S OWN WALLET
                </p>
              </div>
            </div>
          </section>

          <Suspense fallback={null}>
            <ScoreboardTeaser />
          </Suspense>

          <section id="how" className="mx-auto max-w-7xl scroll-mt-6 px-6 py-20">
            <p className="hud-label">How it works</p>
            <h2 className="mt-2 text-3xl font-semibold">Draft. Seal. Enforced.</h2>
            <div className="mt-10 grid gap-5 md:grid-cols-3">
              {STEPS.map((s) => (
                <div key={s.n} className="panel group relative overflow-hidden p-6">
                  <span className="absolute top-4 right-5 font-mono text-4xl text-white/5 transition-colors group-hover:text-[var(--l-cyan)]/20">
                    {s.n}
                  </span>
                  <s.icon className="size-5 text-[var(--l-cyan)]" aria-hidden />
                  <h3 className="mt-4 font-medium">{s.title}</h3>
                  <p className="mt-2 text-sm text-[var(--l-dim)]">{s.body}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="mx-auto grid max-w-7xl gap-10 px-6 pb-20 lg:grid-cols-2">
            <div>
              <p className="hud-label">Integrations</p>
              <h2 className="mt-2 text-3xl font-semibold">Works where your agent already runs</h2>
              <ul className="mt-6 space-y-5 text-sm">
                <li className="flex gap-3">
                  <Plug className="mt-0.5 size-4 shrink-0 text-[var(--l-cyan)]" aria-hidden />
                  <span className="text-[var(--l-dim)]">
                    <span className="font-medium text-[var(--l-text)]">MCP server</span> for Claude
                    Code, Cursor and Codex: vault status, quotes, previews and orders as tools.
                  </span>
                </li>
                <li className="flex gap-3">
                  <BadgeCheck className="mt-0.5 size-4 shrink-0 text-[var(--l-cyan)]" aria-hidden />
                  <span className="text-[var(--l-dim)]">
                    <span className="font-medium text-[var(--l-text)]">Agent SDK and REST API</span>{' '}
                    for your own code: one call checks the rules, signs and pays.
                  </span>
                </li>
                <li className="flex gap-3">
                  <Timer className="mt-0.5 size-4 shrink-0 text-[var(--l-cyan)]" aria-hidden />
                  <span className="text-[var(--l-dim)]">
                    <span className="font-medium text-[var(--l-text)]">Full history</span>: every
                    rule change, seal, halt, approval and order, kept append-only.
                  </span>
                </li>
              </ul>
            </div>
            <pre className="panel overflow-x-auto p-6 font-mono text-sm leading-relaxed">
              <span className="text-[var(--l-dim)]"># Claude Code</span>
              {'\n'}
              <span className="text-[var(--l-cyan)]">claude mcp add</span> aetherpay \{'\n'}
              {'  '}--env AETHERPAY_AGENT_KEY=ap_ak_… \{'\n'}
              {'  '}-- npx aetherpay-mcp{'\n\n'}
              <span className="text-[var(--l-dim)]"># then ask your agent</span>
              {'\n'}
              <span className="text-[var(--l-violet)]">&gt;</span> check my trading vault and buy
              $25 of ETH{'\n'}
              {'  '}if the rules allow it
            </pre>
          </section>

          <section className="border-t border-[var(--l-line)]">
            <div className="mx-auto max-w-7xl px-6 py-14">
              <p className="hud-label">Markets</p>
              <p className="mt-2 max-w-2xl text-sm text-[var(--l-dim)]">
                Robinhood Chain stock tokens and major coins, each priced by a Chainlink feed we
                checked on chain. No meme coins.
              </p>
              {[
                ['Stock tokens', stocks],
                ['Coins', coins],
              ].map(([title, list]) => (
                <div key={title as string} className="mt-6">
                  <p className="hud-label">{title as string}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(list as typeof stocks).map((m) => {
                      const chain = PRICE_CHAINS[m.priceChainId];
                      return (
                        <span
                          key={m.symbol}
                          title={`${m.name} · priced on ${chain?.name ?? ''}`}
                          className="flex items-center gap-2 rounded-lg border border-[var(--l-line)] bg-black/20 py-1 pr-2.5 pl-1 font-mono text-xs"
                        >
                          <AssetIcon src={marketLogo(m.symbol)} symbol={m.symbol} size={20} />
                          {m.symbol}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ))}
              <div className="mt-8 flex flex-wrap items-center gap-4">
                <span className="hud-label">Priced on</span>
                {chains.map((c) => (
                  <a
                    key={c.id}
                    href={c.explorer}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 rounded-lg border border-[var(--l-line)] px-3 py-1.5 text-sm hover:border-[var(--l-cyan)]"
                  >
                    <AssetIcon src={c.logo} symbol={c.name} size={20} />
                    {c.name}
                  </a>
                ))}
              </div>
            </div>
          </section>
        </main>

        <footer className="relative z-10 border-t border-[var(--l-line)]">
          <div className="mx-auto max-w-7xl px-6 py-8 text-xs text-[var(--l-dim)]">
            <p>
              Prices are live Chainlink answers read on chain. Trading vaults run on paper balances
              by default; in LIVE mode, swaps are real Uniswap trades (crypto on Arbitrum, stock
              tokens on Robinhood Chain) signed by the agent’s own wallet, and AetherPay never holds
              funds or keys. Backtests use past oracle prices and do not predict future results.
              Logos belong to their owners and identify the assets only. AetherPay does not give
              investment advice and does not recommend any asset.
            </p>
            <p className="mt-2 font-mono">© {new Date().getFullYear()} AETHERPAY</p>
          </div>
        </footer>
      </div>
    </AppShell>
  );
}
