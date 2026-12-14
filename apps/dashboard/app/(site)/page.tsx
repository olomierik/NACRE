import { listSkills } from '@aetherpay/db';
import { Check, Minus } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { HeroScene } from '@/components/site/hero-scene';
import { HowItWorks } from '@/components/site/how-it-works';
import { OpenApp } from '@/components/site/header';
import { Scene } from '@/components/site/scene';
import { SkillCard } from '@/components/site/skill-card';
import { TokenAddress } from '@/components/site/token-address';
import { currentSession } from '@/lib/access';
import { prisma } from '@/lib/db';
import { CONNECTOR_URL, SITE_URL } from '@/lib/skills';

const WORKS_WITH = ['Claude', 'Claude Code', 'Cursor', 'Any MCP app', 'USDC', 'Base', 'Arbitrum'];

const NUMBERS = [
  ['85%', 'of every sale goes to the seller'],
  ['$0', 'is what a failed run costs you'],
  ['1 link', 'connects Claude to every skill'],
  ['3 tries', 'free on a skill, unless its seller sets another number'],
] as const;

const PRODUCTS = [
  {
    art: 'tested',
    label: 'Marketplace',
    title: 'Tested skills',
    text: 'We run every skill against its tests before you pay, and show you the score.',
    href: '/skills',
    go: 'Browse skills',
  },
  {
    art: 'claude',
    label: 'Connector',
    title: 'One link into Claude',
    text: 'Paste a single link in Claude. It can then find and use any skill when you ask.',
    href: '/go/connect',
    go: 'Connect Claude',
  },
  {
    art: 'sell',
    label: 'For sellers',
    title: 'Keep 85%',
    text: 'Turn what you know into a skill, set a price and withdraw your earnings in USDC.',
    href: '/go/skills',
    go: 'Sell a skill',
  },
  {
    art: 'limits',
    label: 'Spending limits',
    title: 'Caps your AI cannot raise',
    text: 'Set what an agent may spend per payment and per day, then seal it.',
    href: '/go/vaults',
    go: 'Set a limit',
  },
  {
    art: 'extension',
    label: 'Browser extension',
    title: 'Skills on any page',
    text: 'Select text on a website and run a skill on it from the side of your browser.',
    note: 'Coming to the Chrome Web Store',
  },
  {
    art: 'bonded',
    label: 'Testnet pilot',
    title: 'Bonded APIs',
    text: 'API sellers lock up money behind their promises. We are testing this on Base Sepolia.',
    href: '/guarantees',
    go: 'See the pilot',
  },
];

const COMPARE = [
  ['Tested by someone other than the seller', 'No', 'Yes, with hidden tests'],
  ['Price of a run that fails', 'You already paid', 'Nothing'],
  ['Try it before paying', 'Rarely', 'Usually 3 free tries'],
  ['Changes after you tried it', 'You cannot tell', 'New version and fingerprint'],
  ['Use it from Claude', 'Copy and paste', 'Just ask for it'],
] as const;

async function LiveSkills() {
  const skills = await listSkills(prisma, { siteUrl: SITE_URL, limit: 6 }).catch(() => []);
  if (skills.length === 0) {
    return (
      <div className="panel flex flex-wrap items-center justify-between gap-5 p-8">
        <div>
          <p className="text-lg">The shelves are open for the first skills.</p>
          <p className="mt-1 text-[var(--l-dim)]">
            Publish one now and it is the first thing visitors see here.
          </p>
        </div>
        <Link href="/go/skills" className="btn btn-line">
          Sell a skill
        </Link>
      </div>
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {skills.map((s) => (
        <SkillCard key={s.slug} s={s} />
      ))}
    </div>
  );
}

export default async function Home() {
  const session = await currentSession();
  const signedIn = Boolean(session?.user.id);

  return (
    <main>
      {/* Pulled up under the menu, so the picture starts at the top of the screen. */}
      <section className="relative -mt-[calc(4rem+env(safe-area-inset-top)+1px)] flex min-h-[100svh] items-end">
        <HeroScene />
        <div className="wrap relative pt-32 pb-14 sm:pb-20">
          <p className="rise flex items-center gap-2.5 text-[15px]">
            <span className="live-dot size-2 rounded-full bg-[var(--l-green)]" aria-hidden />
            Works inside Claude
          </p>
          <h1
            className="rise mt-5 max-w-[13ch] text-[46px] leading-[1.02] sm:text-[76px]"
            style={{ '--d': '0.08s' } as React.CSSProperties}
          >
            AI skills, tested before you pay.
          </h1>
          <p
            className="rise mt-6 max-w-[50ch] text-lg leading-relaxed text-[#c3d1d4]"
            style={{ '--d': '0.16s' } as React.CSSProperties}
          >
            Connect Claude with one link and it can use every skill on Privex. Try first, pay only
            for runs that finish, or sell your own and keep 85%.
          </p>
          <div
            className="rise mt-8 flex flex-wrap gap-3"
            style={{ '--d': '0.24s' } as React.CSSProperties}
          >
            <OpenApp signedIn={signedIn} />
            <Link href="/skills" className="btn btn-line bg-[#05090b]/40">
              Browse skills
            </Link>
          </div>
          <div className="rise mt-8" style={{ '--d': '0.32s' } as React.CSSProperties}>
            <TokenAddress />
          </div>
        </div>
      </section>

      <section aria-label="Works with" className="border-y border-[var(--l-line)]">
        <ul className="wrap flex flex-wrap justify-between gap-x-8 gap-y-3 py-7 text-[17px] text-[var(--l-dim)]">
          {WORKS_WITH.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </section>

      <section className="wrap py-24 sm:py-32">
        <h2 className="text-[34px] leading-tight sm:text-[44px]">The deal, in four numbers</h2>
        <dl className="mt-12 grid grid-cols-2 gap-y-10 border-t border-[var(--l-line)] lg:grid-cols-4">
          {NUMBERS.map(([n, text]) => (
            <div
              key={n}
              className="border-[var(--l-line)] pt-8 pr-5 even:border-l even:pl-5 lg:border-l lg:pl-6 lg:first:border-l-0 lg:first:pl-0"
            >
              <dt className="font-[family-name:var(--font-display)] text-[42px] leading-none font-[350] tracking-[-0.03em] sm:text-[60px]">
                {n}
              </dt>
              <dd className="mt-3 max-w-[24ch] text-[15px] text-[var(--l-dim)]">{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section id="how" className="wrap scroll-mt-20 pb-24 sm:pb-32">
        <h2 className="text-[34px] leading-tight sm:text-[44px]">How a skill earns its place</h2>
        <p className="mt-4 max-w-[58ch] text-[17px] leading-relaxed text-[var(--l-dim)]">
          From the seller’s desk to your chat, with our tests in between.
        </p>
        <div className="mt-12">
          <HowItWorks />
        </div>
      </section>

      <section className="wrap pb-24 sm:pb-32">
        <h2 className="text-[34px] leading-tight sm:text-[44px]">Everything in one place</h2>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PRODUCTS.map((p) => {
            const inside = (
              <>
                <span className="block aspect-[3/2] overflow-hidden">
                  <img
                    src={`/art/${p.art}.webp`}
                    alt=""
                    width={900}
                    height={600}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                </span>
                <span className="flex flex-1 flex-col p-6">
                  <span className="hud-label">{p.label}</span>
                  <span className="mt-2.5 block font-[family-name:var(--font-display)] text-[25px] leading-tight font-[350] tracking-[-0.015em]">
                    {p.title}
                  </span>
                  <span className="mt-2 mb-5 block text-[15px] leading-relaxed text-[var(--l-dim)]">
                    {p.text}
                  </span>
                  <span
                    className={`mt-auto text-[15px] ${p.href ? 'text-[var(--l-cyan)]' : 'text-[var(--l-dim)]'}`}
                  >
                    {p.href ? `${p.go} →` : p.note}
                  </span>
                </span>
              </>
            );
            return p.href ? (
              <Link key={p.art} href={p.href} className="panel lift flex flex-col overflow-hidden">
                {inside}
              </Link>
            ) : (
              <div key={p.art} className="panel flex flex-col overflow-hidden">
                {inside}
              </div>
            );
          })}
        </div>
      </section>

      <section className="border-y border-[var(--l-line)] bg-[#080e11]">
        <div className="wrap grid gap-12 py-24 sm:py-32 lg:grid-cols-[1fr_1.7fr]">
          <div>
            <h2 className="text-[34px] leading-tight sm:text-[44px]">Why not just buy a prompt?</h2>
            <p className="mt-4 max-w-[40ch] text-[17px] leading-relaxed text-[var(--l-dim)]">
              You can. But you find out whether it works after you paid.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[15px]">
              <thead>
                <tr className="text-[var(--l-dim)]">
                  <th className="pb-4 font-normal">
                    <span className="sr-only">What</span>
                  </th>
                  <th className="pr-6 pb-4 font-normal">A prompt from a shop</th>
                  <th className="pb-4 font-normal text-[var(--l-text)]">A skill on Privex</th>
                </tr>
              </thead>
              <tbody>
                {COMPARE.map(([what, them, us]) => (
                  <tr key={what} className="border-t border-[var(--l-line)] align-top">
                    <th scope="row" className="py-4 pr-5 font-normal">
                      {what}
                    </th>
                    <td className="py-4 pr-5 text-[var(--l-dim)]">
                      <span className="flex gap-2">
                        <Minus className="mt-1 size-4 shrink-0" aria-hidden />
                        {them}
                      </span>
                    </td>
                    <td className="py-4">
                      <span className="flex gap-2">
                        <Check className="mt-1 size-4 shrink-0 text-[var(--l-green)]" aria-hidden />
                        {us}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="wrap py-24 sm:py-32">
        <div className="mb-10 flex flex-wrap items-end justify-between gap-4">
          <h2 className="text-[34px] leading-tight sm:text-[44px]">On the shelf now</h2>
          <Link href="/skills" className="text-[var(--l-cyan)] hover:underline">
            All skills →
          </Link>
        </div>
        <Suspense fallback={<div className="panel h-40 animate-pulse" />}>
          <LiveSkills />
        </Suspense>
      </section>

      <section className="wrap grid gap-4 pb-24 sm:pb-32 lg:grid-cols-2">
        <div className="panel flex flex-col overflow-hidden">
          <div className="p-8 pb-6">
            <h2 className="text-[30px] leading-tight">For people who use Claude</h2>
            <p className="mt-3 max-w-[46ch] text-[var(--l-dim)]">
              Add the connector once. After that you just ask, and Claude picks the skill.
            </p>
            <Link href="/go/connect" className="btn btn-line mt-6">
              Connect Claude
            </Link>
          </div>
          <div className="mt-auto space-y-3 border-t border-[var(--l-line)] bg-[#080e11] p-8 text-[15px]">
            <p className="ml-auto w-fit max-w-[85%] rounded-2xl bg-[#f4f9f9] px-4 py-2.5 text-[#05090b]">
              Use a Privex skill to list the red flags in this lease.
            </p>
            <p className="w-fit rounded-xl border border-[var(--l-line)] px-4 py-2 font-mono text-[13px] text-[var(--l-cyan)]">
              contract-red-flags
            </p>
            <p className="max-w-[85%] text-[var(--l-dim)]">
              Three clauses deserve a second look. The notice period is longer than your fixed term…
            </p>
          </div>
        </div>
        <div className="panel flex flex-col overflow-hidden">
          <div className="p-8 pb-6">
            <h2 className="text-[30px] leading-tight">For people who build</h2>
            <p className="mt-3 max-w-[46ch] text-[var(--l-dim)]">
              The same link works in any MCP app. Each app you connect gets its own daily limit.
            </p>
            <Link href="/developers" className="btn btn-line mt-6">
              Read the docs
            </Link>
          </div>
          <pre className="mt-auto overflow-x-auto border-t border-[var(--l-line)] bg-[#080e11] p-8 font-mono text-[13px] leading-relaxed">
            <span className="text-[var(--l-cyan)]">claude mcp add</span> --transport http \{'\n'}
            {'  '}privex-skills \{'\n'}
            {'  '}
            {CONNECTOR_URL}
            {'\n\n'}
            <span className="text-[var(--l-gold)]">&gt;</span> find a skill that turns{'\n'}
            {'  '}invoices into JSON
          </pre>
        </div>
      </section>

      <section className="wrap grid gap-12 pb-24 sm:pb-32 lg:grid-cols-[1fr_1.7fr]">
        <h2 className="text-[34px] leading-tight sm:text-[44px]">
          You stay in charge of the money
        </h2>
        <dl className="divide-y divide-[var(--l-line)] border-y border-[var(--l-line)]">
          {[
            ['Prepaid', 'Add USDC on Base or Arbitrum to your balance. No card, no subscription.'],
            ['Capped', 'Each connected app starts at $5 a day and $1 a run. You can change both.'],
            ['Counted', 'Every run, price and refund is listed in your project.'],
            ['Withdrawable', 'Sellers withdraw earnings in USDC on Base, from $10.'],
          ].map(([k, v]) => (
            <div key={k} className="grid gap-1 py-5 sm:grid-cols-[160px_1fr]">
              <dt className="text-lg">{k}</dt>
              <dd className="text-[var(--l-dim)]">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="relative flex min-h-[640px] items-end overflow-hidden border-t border-[var(--l-line)]">
        <Scene className="absolute inset-0">
          <div className="cover-box [--cover-h:640px] [--focus:0.4]">
            <div className="breathe">
              <img
                src="/art/close.webp"
                alt=""
                loading="lazy"
                className="absolute inset-0 size-full object-cover"
              />
            </div>
            <div className="mist" />
          </div>
          <div className="absolute inset-0 bg-[linear-gradient(to_top,#05090b_4%,rgba(5,9,11,0.5)_45%,transparent_80%)]" />
        </Scene>
        <div className="wrap relative pb-20">
          <h2 className="max-w-[16ch] text-[40px] leading-[1.05] sm:text-[60px]">
            Give Claude its first skill.
          </h2>
          <div className="mt-8 flex flex-wrap gap-3">
            <OpenApp signedIn={signedIn} />
            <Link href="/go/skills" className="btn btn-line bg-[#05090b]/40">
              Sell a skill
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
