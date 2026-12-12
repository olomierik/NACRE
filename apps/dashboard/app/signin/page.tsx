import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth, devLoginEnabled, signIn } from '@/auth';
import { ConnectWallet } from '@/components/connect-wallet';
import { LogoMark } from '@/components/logo-mark';
import { safeNext } from '@/lib/next-path';

export const metadata: Metadata = { title: 'Connect wallet' };

export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const next = safeNext((await searchParams).next) ?? undefined;
  const session = await auth();
  if (session?.user.id) redirect(next ?? '/projects');

  return (
    <div className="landing relative flex min-h-screen items-center justify-center overflow-hidden px-6">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="glow absolute inset-0" />
        <div className="grid-bg absolute inset-0" />
      </div>
      <main className="panel relative z-10 w-full max-w-sm p-8 text-center">
        <Link href="/" className="inline-flex items-center gap-2 font-mono text-sm tracking-wider">
          <span className="flex size-7 items-center justify-center rounded-md border border-[var(--l-line)] bg-black/40">
            <LogoMark className="size-4 text-[var(--l-cyan)]" aria-hidden />
          </span>
          {BRAND.toUpperCase()}
        </Link>
        <h1 className="mt-6 text-2xl font-semibold">Connect your wallet</h1>
        <p className="mt-2 text-sm text-[var(--l-dim)]">
          Your wallet is your account. No email, no password, no sign-up form.
        </p>
        <ConnectWallet
          next={next}
          className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--l-cyan)] px-5 py-3 text-sm font-medium text-[#04060c] shadow-[0_0_30px_-6px_var(--l-cyan)] hover:bg-white"
        />
        {devLoginEnabled ? (
          <form
            className="mt-6 space-y-2 text-left"
            action={async (form: FormData) => {
              'use server';
              await signIn('dev', { email: form.get('email'), redirectTo: '/projects' });
            }}
          >
            <label htmlFor="email" className="hud-label">
              Development login
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              placeholder="you@example.com"
              className="w-full rounded-md border border-[var(--l-line)] bg-black/30 px-3 py-2 text-sm"
            />
            <button className="w-full rounded-md border border-[var(--l-line)] py-2 text-sm">
              Dev sign-in
            </button>
          </form>
        ) : null}
      </main>
    </div>
  );
}
