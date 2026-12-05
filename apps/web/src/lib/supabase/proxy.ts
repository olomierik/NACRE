import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { publicEnv } from '@/env';

// No page redirects signed-out visitors: they can open every page of the app, and each
// page asks them to sign in where it needs an account (components/auth/sign-in-gate.tsx).
// The API still enforces sign-in, 2FA and roles on every request.

// Source: supabase/supabase examples/auth/nextjs/lib/supabase/proxy.ts
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, options);
          });
          // Cache headers stop CDNs caching a response that carries a session.
          Object.entries(headers).forEach(([key, value]) => {
            supabaseResponse.headers.set(key, value);
          });
        },
      },
    },
  );

  // Do not run code between createServerClient and getClaims() (see official example).
  // getClaims() refreshes an expiring session and verifies the token signature.
  await supabase.auth.getClaims();

  // Must return supabaseResponse as-is so refreshed cookies reach the browser.
  return supabaseResponse;
}
