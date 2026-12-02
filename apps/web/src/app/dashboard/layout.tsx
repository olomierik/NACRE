'use client';

import { Loader2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Sidebar } from '@/components/dashboard/sidebar';
import { ApiError } from '@/lib/api';
import { useMe } from '@/lib/queries';

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const me = useMe();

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
        <p className="font-medium">We couldn’t reach the Nacre API.</p>
        <p className="text-sm text-muted-foreground">{me.error.message}</p>
      </div>
    );
  }

  return (
    <div className="flex h-dvh">
      <Sidebar email={me.data.user.email} />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1100px] px-8 py-10">{children}</div>
      </main>
    </div>
  );
}
