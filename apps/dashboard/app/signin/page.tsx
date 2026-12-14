import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth, devLoginEnabled, signIn } from '@/auth';
import { ConnectWallet } from '@/components/connect-wallet';
import { LogoMark } from '@/components/logo-mark';
import { Circuit } from '@/components/site/circuit';
import { PRIVY } from '@/lib/wallet-options';
import { safeNext } from '@/lib/next-path';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const next = safeNext((await searchParams).next) ?? undefined;
  const session = await auth();
  if (session?.user.id) redirect(next ?? '/projects');

  return (
    <div className="landing relative flex min-h-screen items-center justify-center overflow-hidden px-5 py-10">
      <Circuit className="inset-0" />
      <main className="panel relative z-10 w-full max-w-md p-8 text-center sm:p-10">
        <Link href="/" className="inline-flex items-center gap-2.5 text-[17px] font-medium">
          <LogoMark className="size-6 text-[var(--l-cyan)]" aria-hidden />
          {BRAND}
        </Link>
        <h1 className="mt-7 text-[34px] leading-tight">Sign in or sign up</h1>
        <p className="mt-3 text-[15px] text-[var(--l-dim)]">
          No password to remember. New here? Signing in makes your account.
        </p>
        {PRIVY ? (
          <ConnectWallet
            direct
            next={next}
            label="Continue with Google, email or wallet"
            className="btn btn-solid mt-7 w-full"
          />
        ) : null}
        <ConnectWallet
          next={next}
          className={`btn ${PRIVY ? 'btn-line mt-3' : 'btn-solid mt-7'} w-full`}
        />
        <p className="mt-6 text-[13px] text-[var(--l-dim)]">
          By continuing you accept the{' '}
          <Link href="/terms" className="underline underline-offset-2 hover:text-[var(--l-text)]">
            terms
          </Link>{' '}
          and{' '}
          <Link href="/privacy" className="underline underline-offset-2 hover:text-[var(--l-text)]">
            privacy policy
          </Link>
          .
        </p>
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
