import { describe, expect, it } from 'vitest';
import { isSameOriginPost, nextPath, parseEmailLink, toOtpType } from './email-link';

const ORIGIN = 'https://ericacfo.com';
const getter = (o: Record<string, string>) => (k: string) => o[k] ?? null;
const headers = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });

describe('toOtpType', () => {
  it('accepts Supabase email OTP types only', () => {
    expect(toOtpType('signup')).toBe('signup');
    expect(toOtpType('recovery')).toBe('recovery');
    expect(toOtpType('sms')).toBeNull();
    expect(toOtpType(null)).toBeNull();
  });
});

describe('nextPath', () => {
  it('keeps same-origin paths and drops other origins', () => {
    expect(nextPath('/dashboard/keys', ORIGIN, '/dashboard')).toBe('/dashboard/keys');
    expect(nextPath(`${ORIGIN}/reset-password?x=1`, ORIGIN, '/')).toBe('/reset-password?x=1');
    expect(nextPath('https://evil.example/x', ORIGIN, '/dashboard')).toBe('/dashboard');
    expect(nextPath('//evil.example', ORIGIN, '/dashboard')).toBe('/dashboard');
    expect(nextPath(null, ORIGIN, '/dashboard')).toBe('/dashboard');
  });
});

describe('parseEmailLink', () => {
  it('reads a signup link with the dashboard as default target', () => {
    expect(parseEmailLink(getter({ token_hash: 'abc', type: 'signup' }), ORIGIN)).toEqual({
      tokenHash: 'abc',
      type: 'signup',
      next: '/dashboard',
    });
  });

  it('sends recovery links to the reset page by default', () => {
    expect(parseEmailLink(getter({ token_hash: 'abc', type: 'recovery' }), ORIGIN)?.next).toBe(
      '/reset-password',
    );
  });

  it('rejects missing or unknown parts', () => {
    expect(parseEmailLink(getter({ type: 'signup' }), ORIGIN)).toBeNull();
    expect(parseEmailLink(getter({ token_hash: 'abc', type: 'nope' }), ORIGIN)).toBeNull();
    expect(
      parseEmailLink(getter({ token_hash: 'a'.repeat(513), type: 'signup' }), ORIGIN),
    ).toBeNull();
  });
});

describe('isSameOriginPost', () => {
  it('accepts our own origin and rejects others', () => {
    expect(isSameOriginPost(headers({ origin: ORIGIN }), 'ericacfo.com')).toBe(true);
    expect(isSameOriginPost(headers({ origin: 'https://evil.example' }), 'ericacfo.com')).toBe(
      false,
    );
    expect(isSameOriginPost(headers({ origin: 'null' }), 'ericacfo.com')).toBe(false);
  });

  it('falls back to Referer, and allows requests with neither', () => {
    expect(isSameOriginPost(headers({ referer: `${ORIGIN}/auth/verify` }), 'ericacfo.com')).toBe(
      true,
    );
    expect(isSameOriginPost(headers({ referer: 'https://evil.example/' }), 'ericacfo.com')).toBe(
      false,
    );
    expect(isSameOriginPost(headers({}), 'ericacfo.com')).toBe(true);
  });
});
