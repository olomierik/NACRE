'use client';

import { Loader2Icon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type SubmitEvent } from 'react';
import { Field, FormAlert, FormHeader } from '@/components/auth/form-bits';
import { TotpInput } from '@/components/auth/totp-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { safeNextPath } from '@/lib/safe-redirect';
import { createClient } from '@/lib/supabase/client';

type Step = 'password' | 'mfa';

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get('next'));
  const [step, setStep] = useState<Step>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Arriving with a password-only session (e.g. redirected by the dashboard): go to 2FA.
  useEffect(() => {
    const supabase = createClient();
    void supabase.auth.mfa.getAuthenticatorAssuranceLevel().then(({ data }) => {
      if (data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2') setStep('mfa');
    });
  }, []);

  const finish = () => {
    router.replace(next);
    router.refresh();
  };

  async function onPassword(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    setUnconfirmed(false);
    setBusy(true);
    const supabase = createClient();
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    if (err) {
      setBusy(false);
      if (err.code === 'email_not_confirmed') {
        setUnconfirmed(true);
        setError('Please confirm your email address first.');
      } else {
        setError('Incorrect email or password.');
      }
      return;
    }
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    setBusy(false);
    if (aal?.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') {
      setStep('mfa');
      return;
    }
    finish();
  }

  async function onMfa(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const supabase = createClient();
    const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
    const factor = factors?.totp[0];
    if (listErr || !factor) {
      setBusy(false);
      setError('No authenticator is set up for this account.');
      return;
    }
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code,
    });
    setBusy(false);
    if (err) {
      setError('That code didn’t work. Check your authenticator app and try again.');
      setCode('');
      return;
    }
    finish();
  }

  async function resend() {
    const supabase = createClient();
    await supabase.auth.resend({ type: 'signup', email });
    setNotice('If that address is waiting for confirmation, we’ve sent a new link.');
  }

  async function cancelMfa() {
    await createClient().auth.signOut();
    setStep('password');
    setCode('');
    setError(null);
  }

  if (step === 'mfa') {
    return (
      <>
        <FormHeader
          title="Two-factor verification"
          subtitle="Enter the 6-digit code from your authenticator app."
        />
        <form onSubmit={(e) => void onMfa(e)} className="space-y-5">
          {error && <FormAlert>{error}</FormAlert>}
          <Field id="totp" label="Authentication code">
            <TotpInput value={code} onChange={setCode} autoFocus />
          </Field>
          <Button type="submit" className="w-full" size="lg" disabled={busy || code.length !== 6}>
            {busy && <Loader2Icon className="animate-spin" />} Verify
          </Button>
          <button
            type="button"
            onClick={() => void cancelMfa()}
            className="w-full text-center text-sm text-muted-foreground hover:text-foreground"
          >
            Use a different account
          </button>
        </form>
      </>
    );
  }

  return (
    <>
      <FormHeader
        title="Welcome back"
        subtitle={
          <>
            New to Erica CFO Labs?{' '}
            <Link href="/signup" className="text-foreground underline-offset-4 hover:underline">
              Create an account
            </Link>
          </>
        }
      />
      <form onSubmit={(e) => void onPassword(e)} className="space-y-5">
        {error && (
          <FormAlert>
            {error}{' '}
            {unconfirmed && (
              <button
                type="button"
                onClick={() => void resend()}
                className="underline underline-offset-4"
              >
                Resend the link
              </button>
            )}
          </FormAlert>
        )}
        {notice && <FormAlert kind="success">{notice}</FormAlert>}
        <Field id="email" label="Email">
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
          />
        </Field>
        <Field
          id="password"
          label="Password"
          hint={
            <Link
              href="/forgot-password"
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Forgot password?
            </Link>
          }
        >
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
        </Field>
        <Button type="submit" className="w-full" size="lg" variant="nacre" disabled={busy}>
          {busy && <Loader2Icon className="animate-spin" />} Sign in
        </Button>
      </form>
    </>
  );
}
