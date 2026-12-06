import type { EmailOtpType } from '@supabase/supabase-js';
import { safeNextPath } from './safe-redirect';

/**
 * Supabase email links (signup confirmation, password recovery, email change) point at
 * /auth/confirm?token_hash=…&type=…&next=… (docs guides/auth/passwords.mdx, "Create token
 * exchange endpoint"). The token works once, so it must only be spent when the person
 * presses a button: email scanners and link previews open links with GET and would
 * otherwise use it up before the person clicks ("otp_expired").
 */
const OTP_TYPES = [
  'signup',
  'invite',
  'magiclink',
  'recovery',
  'email_change',
  'email',
] as const satisfies readonly EmailOtpType[];

export type EmailLinkType = (typeof OTP_TYPES)[number];

export function toOtpType(raw: string | null | undefined): EmailLinkType | null {
  return OTP_TYPES.find((t) => t === raw) ?? null;
}

export interface EmailLink {
  tokenHash: string;
  type: EmailLinkType;
  /** Safe relative path to go to once verified. */
  next: string;
}

/** Turn `next` (relative, or absolute on our own origin) into a safe relative path. */
export function nextPath(raw: string | null | undefined, origin: string, fallback: string): string {
  if (!raw) return fallback;
  try {
    const url = new URL(raw, origin);
    if (url.origin !== origin) return fallback;
    return safeNextPath(url.pathname + url.search, fallback);
  } catch {
    return fallback;
  }
}

type Get = (name: string) => string | null | undefined;

export function parseEmailLink(get: Get, origin: string): EmailLink | null {
  const tokenHash = get('token_hash');
  const type = toOtpType(get('type'));
  if (!tokenHash || tokenHash.length > 512 || !type) return null;
  const fallback = type === 'recovery' ? '/reset-password' : '/dashboard';
  return { tokenHash, type, next: nextPath(get('next'), origin, fallback) };
}

/**
 * Only accept the confirm POST from our own pages, so another site can't submit its own
 * token and sign a visitor into the wrong account. Browsers send Origin on form POSTs; fall
 * back to Referer, and allow requests carrying neither (old clients; no cross-site signal).
 */
export function isSameOriginPost(
  headers: { get(name: string): string | null },
  host: string,
): boolean {
  const source = headers.get('origin') ?? headers.get('referer');
  if (!source || source === 'null') return source === null;
  try {
    return new URL(source).host === host;
  } catch {
    return false;
  }
}

export const EMAIL_LINK_COPY: Record<
  EmailLinkType,
  { title: string; body: string; button: string }
> = {
  signup: {
    title: 'Confirm your email',
    body: 'Press the button to confirm your email address and finish creating your account.',
    button: 'Confirm email',
  },
  invite: {
    title: 'Accept your invitation',
    body: 'Press the button to accept the invitation and sign in.',
    button: 'Accept invitation',
  },
  magiclink: {
    title: 'Sign in',
    body: 'Press the button to sign in.',
    button: 'Sign in',
  },
  recovery: {
    title: 'Reset your password',
    body: 'Press the button to continue and choose a new password.',
    button: 'Continue',
  },
  email_change: {
    title: 'Confirm your new email',
    body: 'Press the button to confirm the change of email address.',
    button: 'Confirm new email',
  },
  email: {
    title: 'Confirm your email',
    body: 'Press the button to confirm your email address.',
    button: 'Confirm email',
  },
};
