import type { EmailOtpType } from '@supabase/supabase-js';
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { safeNextPath } from '@/lib/safe-redirect';
import { createClient } from '@/lib/supabase/server';

const OTP_TYPES = new Set<EmailOtpType>([
  'signup',
  'invite',
  'magiclink',
  'recovery',
  'email_change',
  'email',
]);

function toOtpType(raw: string | null): EmailOtpType | null {
  for (const t of OTP_TYPES) if (t === raw) return t;
  return null;
}

/** Turn `next` (relative, or absolute on our own origin) into a safe relative path. */
function nextPath(request: NextRequest, raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  try {
    const url = new URL(raw, request.nextUrl.origin);
    if (url.origin !== request.nextUrl.origin) return fallback;
    return safeNextPath(url.pathname + url.search, fallback);
  } catch {
    return fallback;
  }
}

/**
 * Email link handler (signup confirmation, password recovery, email change).
 * Requires the Supabase email templates to link to
 * {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=<type>&next={{ .RedirectTo }}
 * Source: supabase docs guides/auth/passwords.mdx ("Create token exchange endpoint").
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const tokenHash = params.get('token_hash');
  const type = toOtpType(params.get('type'));
  const fallback = type === 'recovery' ? '/reset-password' : '/dashboard';
  const next = nextPath(request, params.get('next'), fallback);

  if (tokenHash && type) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) redirect(next);
  }
  redirect('/auth/error');
}
