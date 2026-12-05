'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { useEffect, useState, type ReactNode } from 'react';
import { createClient } from '@/lib/supabase/client';

/**
 * Who the cached data belongs to: the user and their session's assurance level (aal2 once
 * a 2FA challenge passed). Read from the access token's payload only to tell sessions
 * apart; the API verifies every token itself.
 */
function sessionKey(session: Session | null): string {
  if (!session) return 'guest';
  let aal = 'aal1';
  try {
    const payload = session.access_token.split('.')[1] ?? '';
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const claims = JSON.parse(json) as { aal?: unknown };
    if (typeof claims.aal === 'string') aal = claims.aal;
  } catch {
    // Malformed token: treat it as a plain session; the API will refuse it anyway.
  }
  return `${session.user.id}:${aal}`;
}

export function Providers({ children }: { children: ReactNode }) {
  // One QueryClient per browser session (not shared across server requests).
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } }),
  );

  // Visitors can browse signed out, so the cache may hold a guest's (or another user's)
  // results. Reset it whenever the person or their 2FA level changes.
  useEffect(() => {
    let current: string | null = null;
    const { data } = createClient().auth.onAuthStateChange((_event, session) => {
      const next = sessionKey(session);
      if (current !== null && next !== current) void queryClient.resetQueries();
      current = next;
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
