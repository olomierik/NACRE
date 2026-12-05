import { describe, expect, it } from 'vitest';
import { createNonce, isWalletPath, walletCsp } from './csp';

const connect = ['https://api.nacre.example/v1', 'https://abc.supabase.co'];

describe('wallet CSP', () => {
  it('applies to the wallet route only', () => {
    expect(isWalletPath('/dashboard/wallet')).toBe(true);
    expect(isWalletPath('/dashboard/wallet/send')).toBe(true);
    expect(isWalletPath('/dashboard/walletx')).toBe(false);
    expect(isWalletPath('/dashboard')).toBe(false);
  });

  it('allows only nonce-trusted scripts, and only the API and Supabase over the network', () => {
    const csp = walletCsp({ nonce: 'n0nce', dev: false, connect });
    const d: Record<string, string> = Object.fromEntries(
      csp.split('; ').map((x) => [x.split(' ')[0] ?? '', x]),
    );
    expect(d['script-src']).toBe(`script-src 'self' 'nonce-n0nce' 'strict-dynamic'`);
    expect(d['connect-src']).toBe(
      `connect-src 'self' https://api.nacre.example https://abc.supabase.co`,
    );
    expect(d['object-src']).toBe(`object-src 'none'`);
    expect(d['frame-ancestors']).toBe(`frame-ancestors 'none'`);
    expect(csp).not.toMatch(/unsafe-eval|\*/);
    expect(csp).toContain('upgrade-insecure-requests');
  });

  it('relaxes only what `next dev` needs', () => {
    const csp = walletCsp({ nonce: 'n', dev: true, connect });
    expect(csp).toContain(`'strict-dynamic' 'unsafe-eval'`);
    expect(csp).toContain('ws: wss:');
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('makes a fresh 128-bit nonce each time', () => {
    const a = createNonce();
    expect(atob(a)).toHaveLength(16);
    expect(createNonce()).not.toBe(a);
  });
});
