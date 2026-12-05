import Link from 'next/link';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';

export default function AuthErrorPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <Logo />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">This link has expired</h1>
        <p className="mt-2 max-w-sm text-muted-foreground">
          Email links work once and expire after a while. Sign in to request a new one.
        </p>
      </div>
      <Button asChild>
        <Link href="/login">Go to sign in</Link>
      </Button>
    </main>
  );
}
