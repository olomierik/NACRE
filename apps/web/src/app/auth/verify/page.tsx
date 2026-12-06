import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { EMAIL_LINK_COPY, toOtpType } from '@/lib/email-link';

export const metadata: Metadata = {
  title: 'Confirm',
  // The URL carries a one-time token: keep it out of search engines and other sites.
  // Not no-referrer: that makes the form POST send "Origin: null", which we reject.
  robots: { index: false, follow: false },
  referrer: 'same-origin',
};

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

/**
 * Landing page for email links. Opening it spends nothing; the button POSTs the token to
 * /auth/confirm, which verifies it. See apps/web/src/app/auth/confirm/route.ts.
 */
export default async function VerifyPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const tokenHash = one(params.token_hash);
  const type = toOtpType(one(params.type));
  const next = one(params.next);

  if (!tokenHash || !type) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
        <Logo />
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">This link is incomplete</h1>
          <p className="mt-2 max-w-sm text-muted-foreground">
            Open the link from the email again, or sign in to request a new one.
          </p>
        </div>
        <Button asChild>
          <Link href="/login">Go to sign in</Link>
        </Button>
      </main>
    );
  }

  const copy = EMAIL_LINK_COPY[type];
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <Logo />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{copy.title}</h1>
        <p className="mt-2 max-w-sm text-muted-foreground">{copy.body}</p>
      </div>
      <form method="post" action="/auth/confirm">
        <input type="hidden" name="token_hash" value={tokenHash} />
        <input type="hidden" name="type" value={type} />
        {next && <input type="hidden" name="next" value={next} />}
        <Button type="submit" size="lg">
          {copy.button}
        </Button>
      </form>
    </main>
  );
}
