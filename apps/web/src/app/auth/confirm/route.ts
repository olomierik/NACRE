import { NextResponse, type NextRequest } from 'next/server';
import { isSameOriginPost, parseEmailLink } from '@/lib/email-link';
import { createClient } from '@/lib/supabase/server';

/**
 * Email link handler (signup confirmation, password recovery, email change).
 * The Supabase email templates link to
 * {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=<type>&next={{ .RedirectTo }}
 * Source: supabase docs guides/auth/passwords.mdx ("Create token exchange endpoint").
 *
 * GET never spends the one-time token: it only shows a page with a button (/auth/verify),
 * because email scanners and link previews open links before the person does. The button
 * POSTs here, and only then is the token verified.
 */
export function GET(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.pathname = '/auth/verify';
  return NextResponse.redirect(url, 303);
}

export async function POST(request: NextRequest) {
  const origin = request.nextUrl.origin;
  // 303 so the browser follows with a GET, not a second POST.
  const go = (path: string) => NextResponse.redirect(new URL(path, origin), 303);

  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? '';
  if (!isSameOriginPost(request.headers, host)) {
    return new NextResponse('Forbidden', { status: 403 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return go('/auth/error');
  }
  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v : null;
  };
  const link = parseEmailLink(field, origin);
  if (link) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({
      type: link.type,
      token_hash: link.tokenHash,
    });
    if (!error) return go(link.next);
  }
  return go('/auth/error');
}
