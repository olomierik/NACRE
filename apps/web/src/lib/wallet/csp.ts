/**
 * The wallet route's Content Security Policy (docs/WALLET.md, "Web security requirements").
 *
 * Scripts: only our own bundles. Next.js's bootstrap and hydration scripts are inline, so
 * they carry a fresh per-request nonce; 'strict-dynamic' lets those trusted scripts load
 * the app's chunks and nothing else (no third-party scripts, analytics or widgets, and no
 * eval outside `next dev`). Network: only the Nacre API and Supabase Auth.
 * Pattern from Next.js 16 docs: 01-app/02-guides/content-security-policy.md.
 */
export const WALLET_PATH = '/dashboard/wallet';

export function isWalletPath(pathname: string): boolean {
  return pathname === WALLET_PATH || pathname.startsWith(`${WALLET_PATH}/`);
}

export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export function walletCsp(opts: {
  nonce: string;
  dev: boolean;
  connect: readonly string[];
}): string {
  const origins = [...new Set(opts.connect.map((u) => new URL(u).origin))];
  const directives = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${opts.nonce}' 'strict-dynamic'${opts.dev ? ` 'unsafe-eval'` : ''}`,
    // Inline style attributes come from React/Radix; styles cannot run code.
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob:`,
    `font-src 'self'`,
    `connect-src 'self' ${origins.join(' ')}${opts.dev ? ' ws: wss:' : ''}`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    `worker-src 'none'`,
    `manifest-src 'self'`,
  ];
  if (!opts.dev) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}
