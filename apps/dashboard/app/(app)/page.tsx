import { BRAND } from '@aetherpay/core';
import type { GuaranteeView, PlatformStats } from '@aetherpay/db';
import { Activity, Landmark, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { ConnectWallet } from '@/components/connect-wallet';
import { GuaranteeCard } from '@/components/guarantees/guarantee-card';
import { currentSession } from '@/lib/access';
import { dollars, publicGet } from '@/lib/public-api';

const STEPS = [
  {
    icon: Landmark,
    title: 'Sellers post a bond',
    body: 'USDC on Base behind a promise: uptime, p95 response time, error rate, valid format. Terms can only change from the next epoch.',
  },
  {
    icon: Activity,
    title: 'Monitors and receipts measure it',
    body: 'Monitors in several regions call every endpoint each minute; every paid call leaves a receipt signed by both sides.',
  },
  {
    icon: ShieldCheck,
    title: 'Broken promises pay buyers',
    body: 'When an epoch breaks a promise, buyers get a multiple of what they spent, straight from the bond to their wallet.',
  },
];

const btn =
  'inline-flex items-center justify-center rounded-lg px-5 py-2.5 text-sm font-medium transition-colors';
const primary = `${btn} gap-2 bg-[var(--l-cyan)] font-semibold text-[#04060c] shadow-[0_0_30px_-6px_var(--l-cyan)] hover:bg-white`;
const secondary = `${btn} border border-[var(--l-line)] text-[var(--l-text)] hover:border-[var(--l-cyan)]`;

async function BondedApis() {
  const data = await publicGet<{ guarantees: GuaranteeView[] }>('/v1/guarantees', 60);
  const list = (data?.guarantees ?? []).slice(0, 4);
  if (list.length === 0) {
    return (
      <div className="panel p-8 text-center text-sm text-[var(--l-dim)]">
        No bonded APIs yet. Sellers: open your desk and post the first bond on Base Sepolia.
      </div>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {list.map((g) => (
        <GuaranteeCard key={g.id} g={g} />
      ))}
    </div>
  );
}

async function Numbers() {
  const s = await publicGet<PlatformStats>('/v1/public/stats', 300);
  if (!s) return null;
  const items = [
    ['Bonded APIs', String(s.totals.bondedGuarantees)],
    ['USDC bonded', dollars(s.totals.bondedMicros, 0)],
    ['Epochs settled (30 d)', String(s.last30d.epochsSettled)],
    ['Paid to buyers (30 d)', dollars(s.last30d.payoutsMicros)],
  ];
  return (
    <dl className="panel grid grid-cols-2 gap-6 p-6 sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="hud-label">{label}</dt>
          <dd className="mt-2 font-mono text-2xl tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CardsSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="panel h-56 animate-pulse" />
      ))}
    </div>
  );
}

export default async function Home() {
  const session = await currentSession();
  const signedIn = Boolean(session?.user.id);

  return (
    <div className="landing relative min-h-screen overflow-x-hidden">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[900px]">
        <div className="glow absolute inset-0" />
        <div className="grid-bg absolute inset-0" />
      </div>

      <header className="relative z-10 mx-auto flex max-w-7xl items-center justify-end gap-6 px-4 py-5 text-sm text-[var(--l-dim)] sm:px-6">
        <Link href="/guarantees" className="hover:text-[var(--l-text)]">
          Bonded APIs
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
        <section className="mx-auto max-w-7xl px-4 pt-10 pb-14 sm:px-6">
          <h1 className="max-w-3xl text-4xl leading-[1.05] font-semibold tracking-tight sm:text-6xl">
            <span className="grad-text">APIs that pay you back</span>
            <br />
            when they break.
          </h1>
          <p className="mt-6 max-w-2xl text-lg text-[var(--l-dim)]">
            x402 payments are final. Bonded API Guarantees lets sellers back their promises with a
            USDC bond on Base, and pays buyers from it automatically when a promise is broken.
            Agents check the bond in code before they pay.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            {signedIn ? (
              <Link href="/projects" className={primary}>
                Open your desk
              </Link>
            ) : (
              <ConnectWallet label="Start with your wallet" className={primary} />
            )}
            <Link href="/guarantees" className={secondary}>
              Browse bonded APIs
            </Link>
            <Link href="/payouts" className={secondary}>
              Check your payouts
            </Link>
          </div>
          <div className="mt-10">
            <Suspense fallback={<div className="panel h-24 animate-pulse" />}>
              <Numbers />
            </Suspense>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="mb-6 flex items-end justify-between gap-4">
            <h2 className="text-2xl font-semibold">Bonded APIs</h2>
            <Link href="/guarantees" className="text-sm text-[var(--l-cyan)] hover:underline">
              All bonded APIs →
            </Link>
          </div>
          <Suspense fallback={<CardsSkeleton />}>
            <BondedApis />
          </Suspense>
        </section>

        <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
          <h2 className="text-2xl font-semibold">How it works</h2>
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
          <p className="mt-6 max-w-3xl text-sm text-[var(--l-dim)]">
            Payout per buyer and epoch: the smaller of k × its spend in broken minutes and its share
            of the epoch cap, with no buyer taking more than 20% of the cap. Results wait 24 hours
            for a dispute, then anyone can claim with a Merkle proof; the USDC always goes to the
            buyer&rsquo;s own wallet.
          </p>
        </section>

        <section
          id="agents"
          className="mx-auto grid max-w-7xl scroll-mt-6 items-center gap-10 px-4 pb-20 sm:px-6 lg:grid-cols-2"
        >
          <div>
            <h2 className="text-2xl font-semibold">Check a seller before paying</h2>
            <p className="mt-3 max-w-md text-[var(--l-dim)]">
              Claude, Cursor or Codex can look up a guarantee, read its reliability score and claim
              payouts through the MCP server, with no key. Pair it with sealed spending limits: the
              limits cap what an agent spends, the bond refunds bad calls.
            </p>
          </div>
          <pre className="panel overflow-x-auto p-6 font-mono text-sm leading-relaxed">
            <span className="text-[var(--l-cyan)]">claude mcp add</span> --transport http \{'\n'}
            {'  '}privex https://api.privex.world/mcp{'\n\n'}
            <span className="text-[var(--l-violet)]">&gt;</span> is the forecast API bonded, and
            {'\n'}
            {'  '}how reliable was it this month?
          </pre>
        </section>
      </main>

      <footer className="relative z-10 border-t border-[var(--l-line)]">
        <div className="mx-auto max-w-7xl px-4 py-8 text-xs text-[var(--l-dim)] sm:px-6">
          <p>
            Bonds and payouts are held by smart contracts on Base; {BRAND} never holds funds or
            keys. A bond is the seller&rsquo;s own collateral behind its own service credits, not
            insurance sold by {BRAND}. The contracts are unaudited during the testnet pilot.
          </p>
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            {[
              ['/guarantees', 'Bonded APIs'],
              ['/payouts', 'Payouts'],
              ['/leaderboard', 'Leaderboard'],
              ['/stats', 'Stats'],
              ['/status', 'Status'],
              ['/terms', 'Terms'],
            ].map(([href, label]) => (
              <Link key={href} href={href ?? '/'} className="hover:text-[var(--l-text)]">
                {label}
              </Link>
            ))}
          </p>
          <p className="mt-2 font-mono">
            © {new Date().getFullYear()} {BRAND.toUpperCase()}
          </p>
        </div>
      </footer>
    </div>
  );
}
