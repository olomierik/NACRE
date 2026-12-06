import {
  ArrowRightIcon,
  BarChart3Icon,
  BoxesIcon,
  CpuIcon,
  EyeOffIcon,
  FingerprintIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  PickaxeIcon,
  PlugIcon,
  ShieldCheckIcon,
  SplitIcon,
  WalletIcon,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CopyButton } from '@/components/copy-button';
import { CodeWindow } from '@/components/marketing/code-window';
import { RoutingDiagram } from '@/components/marketing/routing-diagram';
import { SiteFooter } from '@/components/marketing/site-footer';
import { SiteHeader } from '@/components/marketing/site-header';
import { quickstartSnippets } from '@/components/marketing/snippets';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { publicEnv } from '@/env';

const PROVIDERS = [
  'Anthropic',
  'OpenAI',
  'Google Gemini',
  'OpenRouter',
  'Together AI',
  'Groq',
  'DeepSeek',
  'Mistral',
  'Pearl miners',
];

function Section({
  id,
  eyebrow,
  title,
  intro,
  children,
}: {
  id: string;
  eyebrow: string;
  title: ReactNode;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-20 border-t border-white/[0.06] py-24">
      <div className="mx-auto max-w-6xl px-6">
        <p className="mb-3 font-mono text-xs tracking-widest text-muted-foreground uppercase">
          {eyebrow}
        </p>
        <h2 className="max-w-2xl text-3xl font-semibold tracking-[-0.03em] sm:text-4xl">{title}</h2>
        {intro && <p className="mt-4 max-w-2xl text-lg text-muted-foreground">{intro}</p>}
        <div className="mt-12">{children}</div>
      </div>
    </section>
  );
}

function Feature({
  icon,
  title,
  children,
  className = '',
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`group relative rounded-xl border border-white/[0.08] bg-white/[0.02] p-6 transition hover:border-white/[0.14] hover:bg-white/[0.035] ${className}`}
    >
      <div className="mb-4 flex size-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-foreground/90 [&_svg]:size-[18px]">
        {icon}
      </div>
      <h3 className="font-semibold tracking-tight">{title}</h3>
      <div className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </div>
  );
}

const SECURITY = [
  {
    icon: <KeyRoundIcon />,
    title: 'API keys shown once, stored hashed',
    body: 'We keep only a SHA-256 hash and a short visible prefix. Lose a key? Revoke it and make a new one.',
  },
  {
    icon: <LockKeyholeIcon />,
    title: 'Your provider keys, encrypted',
    body: 'Bring-your-own-keys are encrypted at rest with AES-256-GCM envelope encryption and never returned by our API — you only ever see the last four characters.',
  },
  {
    icon: <EyeOffIcon />,
    title: 'Prompts not stored by default',
    body: 'We meter tokens, not content. Prompt and response logging is off unless you switch it on for your account.',
  },
  {
    icon: <FingerprintIcon />,
    title: 'Two-factor authentication',
    body: 'TOTP 2FA for every account, enforced server-side: a password alone can’t reach your keys once 2FA is on.',
  },
  {
    icon: <ShieldCheckIcon />,
    title: 'No silent fallback to paid keys',
    body: 'If your own provider key fails, we tell you — we never quietly switch to billing you through ours unless you opt in.',
  },
  {
    icon: <WalletIcon />,
    title: 'Non-custodial by design',
    body: 'The Pearl wallet keeps seed phrases and private keys on your device. Our servers never see them.',
  },
];

const ROADMAP = [
  {
    status: 'live' as const,
    label: 'Early access',
    title: 'Developer API',
    body: 'One key for Claude, GPT, Gemini and open models. OpenAI-compatible, streaming, tools, BYOK, automatic fallback, prepaid credits.',
    icon: <PlugIcon />,
  },
  {
    status: 'soon' as const,
    label: 'Coming soon',
    title: 'Compute network',
    body: 'GPU owners who mine Pearl register their endpoints, serve paid inference jobs and earn on top of block rewards.',
    icon: <CpuIcon />,
  },
  {
    status: 'live' as const,
    label: 'Live',
    title: 'Mining pool',
    body: 'Point your Pearl miner at the pool and earn from every block it finds, split by your shares. Payouts go straight into the block, so we never hold your PRL. 10% pool fee.',
    icon: <PickaxeIcon />,
    href: '/pool',
  },
  {
    status: 'live' as const,
    label: 'Live',
    title: 'Pearl wallet',
    body: 'A non-custodial PRL wallet in your dashboard, with quantum-resistant addresses and guards against wrong networks, fake tokens and address poisoning.',
    icon: <WalletIcon />,
  },
];

/**
 * Read from the contract on Robinhood Chain mainnet (chain ID 4663) via
 * https://rpc.mainnet.chain.robinhood.com on 2026-12-05: name() "Deflational PRL",
 * symbol() "DPRL", decimals() 18, totalSupply() 10^27 (1,000,000,000 DPRL).
 */
const TOKEN = {
  name: 'Deflational PRL',
  symbol: 'DPRL',
  address: '0xe03508402f7bd0c72a6104fd71b3ab71e45bea15',
  facts: [
    ['Network', 'Robinhood Chain (chain ID 4663)'],
    ['Symbol', 'DPRL'],
    ['Standard', 'ERC-20, 18 decimals'],
    ['Total supply', '1,000,000,000 DPRL'],
  ],
} as const;

const FAQ = [
  {
    q: 'Is it really a drop-in replacement for the OpenAI SDK?',
    a: 'Yes — that’s the goal of the API. Point the official OpenAI SDK (or any OpenAI-compatible client) at Erica CFO Labs’ base URL with your Erica CFO Labs key. Chat completions, streaming, tool calling and JSON mode use the same request and response shapes, and errors use the same format.',
  },
  {
    q: 'What happens when a provider goes down?',
    a: 'If a provider fails or times out before the first token, Erica CFO Labs retries on another provider serving the same model. It only switches to a different model if you used an alias like auto-cheap or explicitly allowed model fallback.',
  },
  {
    q: 'What is BYOK, and what does it cost?',
    a: 'Bring your own key: save your own Anthropic, OpenAI or other provider keys and Erica CFO Labs uses them for your requests. The provider bills you directly for tokens; Erica CFO Labs charges a platform fee for routing, fallback and analytics — never a markup on tokens.',
  },
  {
    q: 'Do you store my prompts?',
    a: 'Not by default. We record token counts, latency and cost for billing and your usage dashboard. Storing request content is an opt-in setting per account.',
  },
  {
    q: 'What is Pearl, and why does it make models cheaper?',
    a: 'Pearl (PRL) is a proof-of-useful-work blockchain: its mining work is the same matrix multiplication that AI inference uses. A GPU serving inference can mine at the same time, so part of the mining reward can subsidise the price of the inference itself.',
  },
];

export default function HomePage() {
  const snippets = quickstartSnippets(publicEnv.NEXT_PUBLIC_API_URL);

  return (
    <>
      <SiteHeader />
      <main>
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="dot-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_70%_60%_at_50%_0%,black,transparent)]" />
          <div className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-nacre opacity-[0.13] blur-[120px]" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-14 px-6 pt-20 pb-24 lg:grid-cols-[1.05fr_1fr] lg:pt-28 [&>*]:min-w-0">
            <div>
              <Badge className="mb-6">
                <span className="size-1.5 rounded-full bg-success" aria-hidden />
                Built on Pearl (PRL) · Early access
              </Badge>
              <h1 className="text-[42px] leading-[1.05] font-semibold tracking-[-0.035em] sm:text-6xl">
                Run AI. Mine Pearl. <span className="text-nacre">Keep it yours.</span>
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
                One OpenAI-compatible API for Claude, GPT, Gemini and open models, with automatic
                fallback. A GPU marketplace where owners set their own prices. A mining pool that
                pays you in every block it finds. And a non-custodial PRL wallet with
                quantum-resistant addresses.
              </p>
              <div className="mt-9 flex flex-wrap gap-3">
                <Button asChild size="lg" variant="nacre">
                  <Link href="/signup">
                    Get your API key <ArrowRightIcon />
                  </Link>
                </Button>
                <Button asChild size="lg" variant="outline">
                  <a href="#how-it-works">See how it works</a>
                </Button>
              </div>
              <ul className="mt-9 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
                {[
                  'Prompts not stored by default',
                  'API keys hashed, provider keys encrypted',
                  'Seed phrases never leave your device',
                  'The pool never holds your PRL',
                ].map((t) => (
                  <li key={t} className="flex items-center gap-2">
                    <ShieldCheckIcon className="size-4 text-nacre-aqua" aria-hidden />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="relative">
              <div className="pointer-events-none absolute -inset-px rounded-xl bg-nacre opacity-25 blur-xl" />
              <CodeWindow snippets={snippets} className="relative" />
              <p className="mt-3 text-center text-xs text-muted-foreground">
                Highlighted lines are the only change to your existing OpenAI code.
              </p>
            </div>
          </div>
        </section>

        {/* Works with */}
        <section aria-label="Supported providers" className="border-t border-white/[0.06] py-10">
          <div className="mx-auto max-w-6xl px-6">
            <p className="mb-5 text-center text-xs tracking-widest text-muted-foreground uppercase">
              Route to models from
            </p>
            <ul className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3 font-mono text-sm text-foreground/60">
              {PROVIDERS.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        </section>

        {/* Features */}
        <Section
          id="features"
          eyebrow="Product"
          title="Everything between your code and the model."
          intro="Erica CFO Labs handles routing, failover, keys and metering, so you can switch models with a string instead of a rewrite."
        >
          <div className="grid gap-4 md:grid-cols-6 [&>*]:min-w-0">
            <Feature
              icon={<SplitIcon />}
              title="Routing with automatic fallback"
              className="md:col-span-4"
            >
              <p>
                Pick a model, or an alias like{' '}
                <code className="font-mono text-foreground/80">auto-cheap</code> and let the router
                choose on price, latency and reliability. Failures before the first token are
                retried on another provider; unhealthy providers are taken out of rotation
                automatically.
              </p>
              <div className="mt-6 rounded-lg border border-white/[0.07] bg-black/20 p-4">
                <RoutingDiagram />
              </div>
            </Feature>
            <Feature icon={<KeyRoundIcon />} title="Bring your own key" className="md:col-span-2">
              Use your own Anthropic, OpenAI or Google keys. The provider bills you for tokens; we
              add routing, fallback and one dashboard — with zero token markup.
            </Feature>
            <Feature icon={<CpuIcon />} title="Low-cost open models" className="md:col-span-2">
              Open models routed to GPUs that mine Pearl while they serve you, so part of the mining
              reward offsets the price.
            </Feature>
            <Feature icon={<PlugIcon />} title="OpenAI-compatible" className="md:col-span-2">
              Chat completions, streaming, tool calling and JSON mode in the shapes your code
              already expects — including error formats.
            </Feature>
            <Feature icon={<BarChart3Icon />} title="Usage you can read" className="md:col-span-2">
              Spend and tokens by model, key and provider, with a request log that records metadata
              — not your content.
            </Feature>
          </div>
        </Section>

        {/* How it works */}
        <Section
          id="how-it-works"
          eyebrow="Get started"
          title="From sign-up to first response in minutes."
        >
          <ol className="grid gap-4 md:grid-cols-3">
            {[
              ['Create an account', 'Sign up with email, verify it, and turn on 2FA in one click.'],
              ['Make an API key', 'Your key is shown once — copy it into your environment.'],
              [
                'Change your base URL',
                'Keep the OpenAI SDK. Swap the base URL and key, choose a model, ship.',
              ],
            ].map(([title, body], i) => (
              <li key={title} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6">
                <span className="font-mono text-sm text-nacre">0{i + 1}</span>
                <h3 className="mt-3 font-semibold tracking-tight">{title}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{body}</p>
              </li>
            ))}
          </ol>
        </Section>

        {/* Pearl */}
        <Section
          id="pearl"
          eyebrow="Why it’s cheaper"
          title={
            <>
              GPUs that earn twice can <span className="text-nacre">charge you less.</span>
            </>
          }
        >
          <div className="grid gap-10 lg:grid-cols-2">
            <div className="space-y-4 text-muted-foreground">
              <p>
                Pearl (PRL) is a proof-of-useful-work blockchain. Instead of hashing, its miners
                prove they performed matrix multiplications — the same operation at the heart of AI
                inference.
              </p>
              <p>
                That means a GPU can serve your request and mine at the same time. Most mining today
                produces no useful output because miners have no paying demand. Erica CFO Labs
                supplies that demand and passes part of the mining subsidy back to you as lower
                prices on open models.
              </p>
              <p className="text-sm">
                Prices depend on the model and on current market conditions, and are always shown
                per model before you call it.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                ['Developers', 'Cheaper open-model inference through one OpenAI-compatible API.'],
                ['GPU owners', 'Paid inference jobs on top of block rewards. Coming soon.'],
                [
                  'Quality',
                  'Miners are health-checked and spot-checked against reference providers before they get traffic.',
                ],
                [
                  'Choice',
                  'Prefer a specific provider? Pin the model and Erica CFO Labs routes only there.',
                ],
              ].map(([t, b]) => (
                <div key={t} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-5">
                  <h3 className="text-sm font-semibold">{t}</h3>
                  <p className="mt-1.5 text-sm text-muted-foreground">{b}</p>
                </div>
              ))}
            </div>
          </div>
        </Section>

        {/* Security */}
        <Section
          id="security"
          eyebrow="Security"
          title="Specific promises, not slogans."
          intro="Here is exactly what we do with your keys and your data."
        >
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {SECURITY.map((s) => (
              <li
                key={s.title}
                className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6"
              >
                <div className="mb-4 text-nacre-aqua [&_svg]:size-5" aria-hidden>
                  {s.icon}
                </div>
                <h3 className="font-semibold tracking-tight">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{s.body}</p>
              </li>
            ))}
          </ul>
        </Section>

        {/* Token */}
        <Section
          id="token"
          eyebrow="Token"
          title={
            <>
              {TOKEN.name} <span className="text-nacre">({TOKEN.symbol})</span>
            </>
          }
          intro="The official Erica CFO Labs token, on Robinhood Chain. It is a separate token from Pearl's native PRL coin."
        >
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6">
            <p className="text-sm font-medium">Contract address (CA)</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="font-mono text-sm break-all text-foreground/90 sm:text-base">
                {TOKEN.address}
              </code>
              <CopyButton value={TOKEN.address} label="Copy CA" />
            </div>
            <dl className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {TOKEN.facts.map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="mt-1 text-sm">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-6 text-xs text-muted-foreground">
              Always check the full contract address before you trade. This page and @EricaCFO on X
              are the only places we publish it, and we will never message you a different one.
            </p>
          </div>
        </Section>

        {/* Roadmap */}
        <Section
          id="roadmap"
          eyebrow="Roadmap"
          title="Built in the open, one layer at a time."
          intro="We label what is available today and what is still being built."
        >
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {ROADMAP.map((r) => (
              <div
                key={r.title}
                className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6"
              >
                <div className="flex items-center justify-between">
                  <div className="text-foreground/90 [&_svg]:size-5" aria-hidden>
                    {r.icon}
                  </div>
                  <Badge variant={r.status}>{r.label}</Badge>
                </div>
                <h3 className="mt-5 font-semibold tracking-tight">{r.title}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{r.body}</p>
                {'href' in r && (
                  <Link
                    href={r.href}
                    className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-foreground hover:underline"
                  >
                    Start mining <ArrowRightIcon className="size-4" aria-hidden />
                  </Link>
                )}
              </div>
            ))}
          </div>
        </Section>

        {/* FAQ */}
        <Section id="faq" eyebrow="FAQ" title="Questions developers ask us.">
          <div className="divide-y divide-white/[0.07] rounded-xl border border-white/[0.08]">
            {FAQ.map((f) => (
              <details key={f.q} className="group p-6 [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 font-medium">
                  {f.q}
                  <span
                    className="text-muted-foreground transition group-open:rotate-45"
                    aria-hidden
                  >
                    +
                  </span>
                </summary>
                <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted-foreground">
                  {f.a}
                </p>
              </details>
            ))}
          </div>
        </Section>

        {/* CTA */}
        <section className="border-t border-white/[0.06] py-24">
          <div className="mx-auto max-w-6xl px-6">
            <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02] px-8 py-16 text-center">
              <div className="pointer-events-none absolute -bottom-32 left-1/2 h-64 w-[700px] -translate-x-1/2 rounded-full bg-nacre opacity-15 blur-[100px]" />
              <BoxesIcon className="mx-auto mb-5 size-8 text-nacre-lilac" aria-hidden />
              <h2 className="text-3xl font-semibold tracking-[-0.03em] sm:text-4xl">
                Every model. One key.
              </h2>
              <p className="mx-auto mt-4 max-w-md text-muted-foreground">
                Create an account, make a key and send your first request in a few minutes.
              </p>
              <div className="mt-8 flex justify-center gap-3">
                <Button asChild size="lg" variant="nacre">
                  <Link href="/signup">
                    Get your API key <ArrowRightIcon />
                  </Link>
                </Button>
                <Button asChild size="lg" variant="outline">
                  <Link href="/login">Sign in</Link>
                </Button>
              </div>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
