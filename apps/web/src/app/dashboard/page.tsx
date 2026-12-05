'use client';

import {
  ArrowRightIcon,
  BookOpenIcon,
  BoxesIcon,
  CheckCircle2Icon,
  CircleIcon,
  CpuIcon,
  KeyRoundIcon,
  MessageSquareCodeIcon,
  PickaxeIcon,
  StoreIcon,
  WalletIcon,
} from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/dashboard/page-header';
import { CodeWindow } from '@/components/marketing/code-window';
import { quickstartSnippets } from '@/components/marketing/snippets';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { publicEnv } from '@/env';
import { formatMicros } from '@/lib/money';
import { useApiKeys, useBillingSummary, useMe, useProviderKeys, useViewer } from '@/lib/queries';

export default function OverviewPage() {
  const { guest } = useViewer();
  return guest ? <GuestOverview /> : <AccountOverview />;
}

const TOUR = [
  {
    href: '/dashboard/models',
    icon: <BoxesIcon />,
    title: 'Models',
    text: 'Every model, with its price per million tokens.',
  },
  {
    href: '/dashboard/playground',
    icon: <MessageSquareCodeIcon />,
    title: 'Playground',
    text: 'Pick a model and write a prompt; sign in to send it.',
  },
  {
    href: '/dashboard/docs',
    icon: <BookOpenIcon />,
    title: 'Docs',
    text: 'Point any OpenAI SDK at Erica CFO Labs.',
  },
  {
    href: '/dashboard/keys',
    icon: <KeyRoundIcon />,
    title: 'API keys',
    text: 'Create keys for your apps (needs an account).',
  },
  {
    href: '/dashboard/wallet',
    icon: <WalletIcon />,
    title: 'Wallet',
    text: 'A non-custodial PRL wallet (needs an account).',
  },
  {
    href: '/dashboard/miner',
    icon: <CpuIcon />,
    title: 'Miner',
    text: 'Earn PRL with your GPU (needs an account).',
  },
  {
    href: '/marketplace',
    icon: <StoreIcon />,
    title: 'GPU marketplace',
    text: 'GPUs serving open models at their owners’ prices.',
  },
  {
    href: '/pool',
    icon: <PickaxeIcon />,
    title: 'Mining pool',
    text: 'Mine Pearl together and get paid in every block.',
  },
];

/** The overview for visitors who are not signed in: a tour of the app. */
function GuestOverview() {
  return (
    <>
      <PageHeader
        title="Welcome to Erica CFO Labs"
        description="Look around: every page is open. You’ll be asked to sign in only for things tied to an account, such as keys, billing, the wallet and mining."
        action={
          <Button asChild variant="nacre">
            <Link href="/signup">
              Create a free account <ArrowRightIcon />
            </Link>
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {TOUR.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <Card className="h-full transition hover:border-white/[0.16]">
              <CardContent>
                <div className="text-nacre-lilac [&_svg]:size-5">{t.icon}</div>
                <p className="mt-3 font-medium">{t.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t.text}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
      <div className="mt-10">
        <h2 className="mb-3 font-semibold tracking-tight">Quick start</h2>
        <CodeWindow snippets={quickstartSnippets(publicEnv.NEXT_PUBLIC_API_URL)} />
        <p className="mt-2 text-xs text-muted-foreground">
          Any OpenAI SDK works: point it at Erica CFO Labs’ base URL and use an Erica CFO Labs key.
        </p>
      </div>
    </>
  );
}

function AccountOverview() {
  const me = useMe();
  const keys = useApiKeys();
  const providerKeys = useProviderKeys();
  const billing = useBillingSummary();
  const b = billing.data;
  const hasCredits = b ? BigInt(b.balanceMicros) > 0n : false;
  const hasProviderKey = (providerKeys.data ?? []).some((k) => k.status === 'valid');
  const hasKey = (keys.data ?? []).some((k) => !k.revokedAt);
  const mfaOn = me.data?.mfa.enrolled ?? false;

  const steps = [
    { done: true, label: 'Create your account and confirm your email' },
    {
      done: mfaOn,
      label: 'Turn on two-factor authentication',
      href: '/dashboard/settings/security',
    },
    { done: hasKey, label: 'Create an API key', href: '/dashboard/keys' },
    {
      done: hasProviderKey,
      label: 'Optional: connect your own provider keys',
      href: '/dashboard/provider-keys',
    },
    { done: hasCredits, label: 'Add credits', href: '/dashboard/billing' },
    {
      done: (b?.requests30d ?? 0) > 0,
      label: 'Make your first request — try the playground',
      href: '/dashboard/playground',
    },
  ];

  return (
    <>
      <PageHeader title="Overview" description={`Signed in as ${me.data?.user.email ?? ''}`} />

      <div className="grid gap-4 md:grid-cols-3">
        {[
          {
            label: 'Credit balance',
            value: b ? formatMicros(b.balanceMicros, { cents: true }) : '—',
            note:
              b && !hasCredits
                ? 'Add credits to use Erica CFO Labs’ provider keys'
                : 'Prepaid, never expires',
            href: '/dashboard/billing',
          },
          {
            label: 'Spend · last 30 days',
            value: b ? formatMicros(b.spend30dMicros) : '—',
            note: b ? `${b.requests30d.toLocaleString()} requests` : '',
          },
          {
            label: 'Requests · last 24 hours',
            value: b ? b.requests24h.toLocaleString() : '—',
            note: b ? `${formatMicros(b.spend24hMicros)} spent` : '',
          },
        ].map((c) => (
          <Card key={c.label}>
            <CardContent>
              <p className="text-sm text-muted-foreground">{c.label}</p>
              <p className="mt-2 font-mono text-2xl tracking-tight">{c.value}</p>
              <p className="mt-1 text-xs text-muted-foreground/70">
                {c.href ? (
                  <Link href={c.href} className="hover:underline">
                    {c.note}
                  </Link>
                ) : (
                  c.note
                )}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1.2fr] [&>*]:min-w-0">
        <Card>
          <CardContent>
            <h2 className="font-semibold tracking-tight">Get set up</h2>
            <ul className="mt-5 space-y-3">
              {steps.map((s) => (
                <li key={s.label} className="flex items-center gap-3 text-sm">
                  {s.done ? (
                    <CheckCircle2Icon className="size-4 text-success" aria-label="Done" />
                  ) : (
                    <CircleIcon className="size-4 text-muted-foreground/50" aria-label="To do" />
                  )}
                  {s.href && !s.done ? (
                    <Link href={s.href} className="flex-1 hover:underline">
                      {s.label}
                    </Link>
                  ) : (
                    <span className={`flex-1 ${s.done ? 'text-muted-foreground' : ''}`}>
                      {s.label}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {!hasKey && (
              <Button asChild className="mt-6" variant="nacre">
                <Link href="/dashboard/keys">
                  Create your first key <ArrowRightIcon />
                </Link>
              </Button>
            )}
          </CardContent>
        </Card>
        <div>
          <h2 className="mb-3 font-semibold tracking-tight">Quick start</h2>
          <CodeWindow snippets={quickstartSnippets(publicEnv.NEXT_PUBLIC_API_URL)} />
          <p className="mt-2 text-xs text-muted-foreground">
            Any OpenAI SDK works: point it at Erica CFO Labs’ base URL and use your Erica CFO Labs
            key.
          </p>
        </div>
      </div>
    </>
  );
}
