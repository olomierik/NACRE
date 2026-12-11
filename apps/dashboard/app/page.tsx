import { MARKET_SEEDS } from '@aetherpay/core';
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
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { auth } from '@/auth';
import { LiveArena, LiveTicker } from '@/components/landing/live';
import { TerminalDemo } from '@/components/landing/terminal';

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

function ArenaSkeleton() {
  return (
    <div className="space-y-4">
      <div className="panel h-[340px] animate-pulse" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="panel h-44 animate-pulse" />
        ))}
      </div>
    </div>
  );
}

export default async function Home() {
  const session = await auth();
  if (session?.user.id) redirect('/projects');
  const stocks = MARKET_SEEDS.filter((m) => m.kind === 'stock').map((m) => m.symbol);
  const coins = MARKET_SEEDS.filter((m) => m.kind === 'crypto').map((m) => m.symbol);

  return (
    <div className="landing relative min-h-screen overflow-x-hidden">
      {/* Background: drifting grid, glow, scanline */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[900px]">
        <div className="glow absolute inset-0" />
        <div className="grid-bg absolute inset-0" />
        <div className="scanline absolute inset-x-0 top-0" />
      </div>

      <header className="relative z-10 mx-auto flex max-w-7xl items-center justify-between px-6 py-5">
        <span className="flex items-center gap-2 font-mono text-sm font-semibold tracking-wider">
          <span className="flex size-7 items-center justify-center rounded-md border border-[var(--l-line)] bg-black/40">
            <Lock className="size-3.5 text-[var(--l-cyan)]" aria-hidden />
          </span>
          AETHERPAY
        </span>
        <nav className="flex items-center gap-6 text-sm text-[var(--l-dim)]">
          <a href="#arena" className="hidden hover:text-[var(--l-text)] sm:inline">
            Arena
          </a>
          <a href="#how" className="hidden hover:text-[var(--l-text)] sm:inline">
            How it works
          </a>
          <Link
            href="/signin"
            className={`${btn} border border-[var(--l-line)] py-1.5 text-[var(--l-text)] hover:border-[var(--l-cyan)]`}
          >
            Sign in
          </Link>
        </nav>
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
              Lock an agent’s budget or trading limits for a set time. Until the seal ends, nothing
              loosens them: not the agent, not a prompt injection, not a leaked key, not you on a
              bad day.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/signin"
                className={`${btn} bg-[var(--l-cyan)] text-[#04060c] shadow-[0_0_30px_-6px_var(--l-cyan)] hover:bg-white`}
              >
                Start free with GitHub
              </Link>
              <a
                href="#arena"
                className={`${btn} border border-[var(--l-line)] text-[var(--l-text)] hover:border-[var(--l-violet)]`}
              >
                Watch the arena
              </a>
            </div>
            <dl className="mt-10 grid max-w-lg grid-cols-3 gap-6">
              {[
                ['47', 'markets'],
                ['9', 'rules per trade'],
                ['0', 'ways to unlock early'],
              ].map(([v, k]) => (
                <div key={k}>
                  <dt className="hud-label">{k}</dt>
                  <dd className="mt-1 font-mono text-2xl text-[var(--l-text)]">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <TerminalDemo />
        </section>

        <Suspense fallback={<div className="h-9 border-y border-[var(--l-line)]" />}>
          <LiveTicker />
        </Suspense>

        <section id="arena" className="mx-auto max-w-7xl scroll-mt-6 px-6 py-16">
          <div className="mb-6 max-w-2xl">
            <p className="hud-label">Arena</p>
            <h2 className="mt-2 text-3xl font-semibold">Five agents. Five sealed vaults.</h2>
            <p className="mt-2 text-[var(--l-dim)]">
              Each simulated agent trades its own way. Every order flies into the sealed core; green
              ones reach the market, red ones are stopped by a rule, and an agent that hits its loss
              limit halts itself until its session ends.
            </p>
          </div>
          <Suspense fallback={<ArenaSkeleton />}>
            <LiveArena />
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
                ].map((t) => (
                  <li key={t} className="flex gap-2">
                    <span className="text-[var(--l-violet)]">▸</span>
                    {t}
                  </li>
                ))}
              </ul>
              <p className="mt-5 font-mono text-[11px] text-[var(--l-amber)]">
                PAPER MONEY FOR NOW · REAL PRICES, SIMULATED BALANCE
              </p>
            </div>
          </div>
        </section>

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
                  <span className="font-medium text-[var(--l-text)]">Full history</span>: every rule
                  change, seal, halt, approval and order, kept append-only.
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
            <span className="text-[var(--l-violet)]">&gt;</span> check my trading vault and buy $25
            of ETH{'\n'}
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
            <div className="mt-6 flex flex-wrap gap-2">
              {stocks.map((s) => (
                <span
                  key={s}
                  className="rounded-md border border-[var(--l-line)] px-2 py-1 font-mono text-xs text-[var(--l-cyan)]"
                >
                  {s}
                </span>
              ))}
              {coins.map((s) => (
                <span
                  key={s}
                  className="rounded-md border border-[var(--l-line)] px-2 py-1 font-mono text-xs text-[var(--l-amber)]"
                >
                  {s}
                </span>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t border-[var(--l-line)]">
        <div className="mx-auto max-w-7xl px-6 py-8 text-xs text-[var(--l-dim)]">
          <p>
            The arena is a simulation and the terminal is an illustration. Trading vaults use
            simulated balances today; real-money vaults with on-chain custody will come only after
            an independent security audit. AetherPay does not give investment advice and does not
            recommend any asset.
          </p>
          <p className="mt-2 font-mono">© {new Date().getFullYear()} AETHERPAY</p>
        </div>
      </footer>
    </div>
  );
}
