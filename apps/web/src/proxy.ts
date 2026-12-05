import type { NextRequest } from 'next/server';
import { publicEnv } from '@/env';
import { updateSession } from '@/lib/supabase/proxy';
import { createNonce, isWalletPath, walletCsp } from '@/lib/wallet/csp';

// Next.js 16 "proxy" (formerly middleware): refreshes the Supabase session on each request
// and redirects signed-out users away from protected pages. The wallet route also gets a
// strict, nonce-based Content Security Policy (docs/WALLET.md).
export async function proxy(request: NextRequest) {
  if (!isWalletPath(request.nextUrl.pathname)) return updateSession(request);

  const nonce = createNonce();
  const csp = walletCsp({
    nonce,
    dev: process.env.NODE_ENV === 'development',
    connect: [publicEnv.NEXT_PUBLIC_API_URL, publicEnv.NEXT_PUBLIC_SUPABASE_URL],
  });
  // Next.js reads the nonce from the request's CSP header and puts it on its own scripts.
  request.headers.set('x-nonce', nonce);
  request.headers.set('Content-Security-Policy', csp);
  const response = await updateSession(request);
  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
