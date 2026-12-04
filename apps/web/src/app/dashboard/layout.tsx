'use client';

import { Loader2Icon, MenuIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Logo } from '@/components/brand/logo';
import { Sidebar } from '@/components/dashboard/sidebar';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { useMe } from '@/lib/queries';

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const me = useMe();
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [navOpen]);

  const needsMfa =
    me.data?.mfa.satisfied === false ||
    (me.error instanceof ApiError && me.error.code === 'mfa_required');
  const signedOut = me.error instanceof ApiError && me.error.status === 401;

  useEffect(() => {
    if (needsMfa) router.replace('/login?next=/dashboard');
    else if (signedOut) router.replace('/login');
  }, [needsMfa, signedOut, router]);

  if (me.isPending || needsMfa || signedOut) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-muted-foreground">
        <Loader2Icon className="size-5 animate-spin" aria-label="Loading" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="font-medium">We couldn’t reach the Erica CFO Labs API.</p>
        <p className="text-sm text-muted-foreground">{me.error.message}</p>
      </div>
    );
  }

  const isAdmin = me.data.user.role === 'admin';

  return (
    <div className="flex h-dvh">
      <Sidebar email={me.data.user.email} isAdmin={isAdmin} className="hidden md:flex" />
      {navOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
        >
          <Sidebar
            email={me.data.user.email}
            isAdmin={isAdmin}
            className="bg-background"
            onNavigate={() => {
              setNavOpen(false);
            }}
          />
          <button
            type="button"
            aria-label="Close menu"
            className="flex-1 bg-black/60 backdrop-blur-sm"
            onClick={() => {
              setNavOpen(false);
            }}
          />
        </div>
      )}
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-40 flex items-center justify-between border-b border-white/[0.06] bg-background/80 px-4 py-3 backdrop-blur md:hidden">
          <Link href="/dashboard" aria-label="Dashboard home">
            <Logo />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open menu"
            aria-expanded={navOpen}
            onClick={() => {
              setNavOpen(true);
            }}
          >
            <MenuIcon />
          </Button>
        </div>
        <div className="mx-auto max-w-[1100px] px-4 py-8 md:px-8 md:py-10">{children}</div>
      </main>
    </div>
  );
}
