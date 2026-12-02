'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Loader2Icon, ShieldCheckIcon, ShieldOffIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { TotpInput } from '@/components/auth/totp-input';
import { CopyButton } from '@/components/copy-button';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { queryKeys, useMe } from '@/lib/queries';
import { toSafeSvgDataUrl } from '@/lib/qr';
import { createClient } from '@/lib/supabase/client';

interface Enrollment {
  factorId: string;
  qrCode: string;
  secret: string;
}

/** TOTP enrollment via Supabase Auth MFA (guides/auth/auth-mfa/totp.mdx). */
function TwoFactorCard() {
  const me = useMe();
  const qc = useQueryClient();
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const enabled = me.data?.mfa.enrolled ?? false;

  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.me });

  async function start() {
    setError(null);
    setBusy(true);
    const supabase = createClient();
    // Clean up any half-finished enrollment from an earlier attempt.
    const { data: factors } = await supabase.auth.mfa.listFactors();
    for (const f of factors?.all ?? []) {
      if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error: err } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}`,
    });
    setBusy(false);
    if (err) {
      setError('Couldn’t start setup. Please try again.');
      return;
    }
    setEnrollment({
      factorId: data.id,
      qrCode: toSafeSvgDataUrl(data.totp.qr_code),
      secret: data.totp.secret,
    });
  }

  async function verify(e: SubmitEvent) {
    e.preventDefault();
    if (!enrollment) return;
    setError(null);
    setBusy(true);
    const { error: err } = await createClient().auth.mfa.challengeAndVerify({
      factorId: enrollment.factorId,
      code,
    });
    setBusy(false);
    if (err) {
      setError('That code didn’t match. Make sure your device clock is correct and try again.');
      setCode('');
      return;
    }
    setEnrollment(null);
    setCode('');
    await refresh();
  }

  async function disable() {
    if (
      !window.confirm(
        'Turn off two-factor authentication? Your account will be protected by your password only.',
      )
    )
      return;
    setError(null);
    setBusy(true);
    const supabase = createClient();
    const { data } = await supabase.auth.mfa.listFactors();
    for (const f of data?.totp ?? []) {
      const { error: err } = await supabase.auth.mfa.unenroll({ factorId: f.id });
      if (err) {
        setError('Couldn’t turn off 2FA. Sign in again with your code, then retry.');
        break;
      }
    }
    await supabase.auth.refreshSession();
    setBusy(false);
    await refresh();
  }

  return (
    <Card>
      <CardContent>
        <div className="flex items-start justify-between gap-6">
          <div className="flex gap-4">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04]">
              {enabled ? (
                <ShieldCheckIcon className="size-5 text-success" />
              ) : (
                <ShieldOffIcon className="size-5 text-muted-foreground" />
              )}
            </div>
            <div>
              <h2 className="font-semibold tracking-tight">Two-factor authentication</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Require a code from an authenticator app (1Password, Google Authenticator, Authy…)
                when you sign in. Once on, our API refuses password-only sessions.
              </p>
            </div>
          </div>
          <Badge variant={enabled ? 'live' : 'muted'}>{enabled ? 'On' : 'Off'}</Badge>
        </div>

        {error && (
          <div className="mt-5">
            <FormAlert>{error}</FormAlert>
          </div>
        )}

        {enrollment ? (
          <form
            onSubmit={(e) => void verify(e)}
            className="mt-6 grid gap-6 rounded-lg border border-white/[0.08] bg-black/20 p-5 sm:grid-cols-[auto_1fr]"
          >
            <div className="self-start rounded-lg bg-white p-2">
              {/* Supabase returns the QR code as an SVG data URL generated server-side. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- data URL, nothing to optimise */}
              <img
                src={enrollment.qrCode}
                alt="QR code for your authenticator app"
                className="size-40"
              />
            </div>
            <div className="space-y-4">
              <ol className="list-decimal space-y-1 pl-4 text-sm text-muted-foreground">
                <li>Scan the QR code with your authenticator app.</li>
                <li>Enter the 6-digit code it shows.</li>
              </ol>
              <div className="text-xs text-muted-foreground">
                Can’t scan? Enter this key manually:
                <div className="mt-1 flex items-center gap-1 rounded-md border border-white/10 bg-black/30 px-2 py-1">
                  <code className="flex-1 font-mono break-all text-foreground/90">
                    {enrollment.secret}
                  </code>
                  <CopyButton value={enrollment.secret} />
                </div>
              </div>
              <TotpInput value={code} onChange={setCode} id="enroll-code" />
              <div className="flex gap-2">
                <Button type="submit" variant="nacre" disabled={busy || code.length !== 6}>
                  {busy && <Loader2Icon className="animate-spin" />} Verify and turn on
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setEnrollment(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          </form>
        ) : (
          <div className="mt-6">
            {enabled ? (
              <Button variant="outline" onClick={() => void disable()} disabled={busy}>
                {busy && <Loader2Icon className="animate-spin" />} Turn off 2FA
              </Button>
            ) : (
              <Button variant="nacre" onClick={() => void start()} disabled={busy}>
                {busy && <Loader2Icon className="animate-spin" />} Set up 2FA
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function SecurityPage() {
  return (
    <>
      <PageHeader title="Security" description="Protect your account and the API keys it holds." />
      <TwoFactorCard />
    </>
  );
}
