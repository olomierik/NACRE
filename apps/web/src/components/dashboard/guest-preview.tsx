'use client';

import { SignInCard } from '@/components/auth/sign-in-gate';
import { PageHeader } from '@/components/dashboard/page-header';

/**
 * Pages a visitor can use without an account. Every other dashboard page shows its
 * GuestPreview (what it does, and a sign-in prompt) until they sign in.
 */
const OPEN_PATHS = ['/dashboard', '/dashboard/models', '/dashboard/playground', '/dashboard/docs'];

export const isOpenToGuests = (pathname: string) => OPEN_PATHS.includes(pathname);

interface Preview {
  /** Path prefix this preview covers. */
  prefix: string;
  title: string;
  description: string;
  why: string;
  points: string[];
}

// Most specific prefix first.
const PREVIEWS: Preview[] = [
  {
    prefix: '/dashboard/keys',
    title: 'API keys',
    description: 'Keys authenticate requests to the Erica CFO Labs API.',
    why: 'API keys belong to your account and are billed to it, so creating one needs you signed in.',
    points: [
      'Create keys for any OpenAI SDK or HTTP client',
      'Each key is shown once, then stored only as a hash',
      'Revoke a key at any time; see when each was last used',
    ],
  },
  {
    prefix: '/dashboard/provider-keys',
    title: 'Provider keys',
    description: 'Use your own Anthropic, OpenAI, Google or other provider keys.',
    why: 'Your provider keys are secrets tied to your account, so this needs you signed in.',
    points: [
      'The provider bills you directly: no markup on tokens',
      'Keys are encrypted at rest and never shown again after saving',
      'Erica CFO Labs adds routing, fallback and one dashboard',
    ],
  },
  {
    prefix: '/dashboard/usage',
    title: 'Usage',
    description: 'Requests, tokens and spend across your keys and the playground.',
    why: 'Usage is your own account’s traffic, so it needs you signed in.',
    points: [
      'Requests and spend over time, by model, key and provider',
      'A searchable log of every request, with latency and tokens',
    ],
  },
  {
    prefix: '/dashboard/billing',
    title: 'Billing',
    description: 'Prepaid credits, your plan, and every transaction on your account.',
    why: 'Billing involves payments, so it needs you signed in.',
    points: [
      'Prepaid credits that never expire',
      'Plans, and every credit and charge on your account',
    ],
  },
  {
    prefix: '/dashboard/wallet',
    title: 'Wallet',
    description: 'A non-custodial PRL wallet in your browser.',
    why: 'The wallet holds money, so it needs you signed in to your account.',
    points: [
      'Your seed phrase and keys never leave your device',
      'Receive and send PRL; see your balance and history',
      'Use it as the payout address for mining',
    ],
  },
  {
    prefix: '/dashboard/miner',
    title: 'Miner',
    description: 'Connect GPUs running Pearl’s vLLM miner and earn PRL.',
    why: 'Mining pays out to you, so it needs an account with two-factor authentication.',
    points: [
      'Serve Erica CFO Labs’ inference traffic and earn PRL',
      'List your GPU on the marketplace at your own price',
      'Join the mining pool and get paid in every block it finds',
    ],
  },
  {
    prefix: '/dashboard/settings',
    title: 'Security',
    description: 'Protect your account and the API keys it holds.',
    why: 'These are your account’s security settings, so they need you signed in.',
    points: ['Two-factor authentication (TOTP)', 'Password and session settings'],
  },
  {
    prefix: '/dashboard/admin',
    title: 'Admin console',
    description: 'For Erica CFO Labs staff.',
    why: 'The admin console is only for staff accounts.',
    points: ['Platform health, providers, prices, miners and payouts'],
  },
];

/** What a guest sees on a dashboard page that needs an account. */
export function GuestPreview({ pathname }: { pathname: string }) {
  const p = PREVIEWS.find((x) => pathname === x.prefix || pathname.startsWith(`${x.prefix}/`)) ?? {
    title: 'Sign in',
    description: '',
    why: 'This page is part of your account, so it needs you signed in.',
    points: [],
  };
  return (
    <>
      <PageHeader title={p.title} description={p.description || undefined} />
      <SignInCard title={`Sign in to use ${p.title}`} why={p.why} points={p.points} />
    </>
  );
}
