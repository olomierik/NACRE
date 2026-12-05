'use client';

import { Loader2Icon, MailCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert, FormHeader } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PASSWORD_MIN_LENGTH, passwordProblem } from '@/lib/password';
import { createClient } from '@/lib/supabase/client';

export function SignupForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    const problem = passwordProblem(password, email);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const { error: err } = await createClient().auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${window.location.origin}/dashboard` },
    });
    setBusy(false);
    if (err) {
      setError(
        err.code === 'weak_password'
          ? 'That password is too weak. Try a longer passphrase.'
          : 'We couldn’t create your account. Please try again.',
      );
      return;
    }
    // Supabase responds the same way for new and existing emails (no account enumeration).
    setSent(true);
  }

  if (sent) {
    return (
      <div className="text-center">
        <div className="mx-auto mb-6 flex size-12 items-center justify-center rounded-full border border-white/10 bg-white/[0.04]">
          <MailCheckIcon className="size-5 text-nacre-aqua" aria-hidden />
        </div>
        <FormHeader
          title="Check your inbox"
          subtitle={
            <>
              We sent a confirmation link to <span className="text-foreground">{email}</span>. Open
              it to activate your account.
            </>
          }
        />
        <p className="text-sm text-muted-foreground">
          Wrong address?{' '}
          <button
            type="button"
            onClick={() => {
              setSent(false);
            }}
            className="text-foreground underline-offset-4 hover:underline"
          >
            Start over
          </button>
        </p>
      </div>
    );
  }

  const problem = password ? passwordProblem(password, email) : null;

  return (
    <>
      <FormHeader
        title="Create your account"
        subtitle={
          <>
            Already have one?{' '}
            <Link href="/login" className="text-foreground underline-offset-4 hover:underline">
              Sign in
            </Link>
          </>
        }
      />
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-5">
        {error && <FormAlert>{error}</FormAlert>}
        <Field id="email" label="Work email">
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
        <Field id="password" label="Password">
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            aria-invalid={problem ? true : undefined}
            aria-describedby="password-help"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
          <p
            id="password-help"
            className={`text-xs ${problem ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {problem ?? `At least ${PASSWORD_MIN_LENGTH} characters. A passphrase works well.`}
          </p>
        </Field>
        <label className="flex items-start gap-3 text-sm text-muted-foreground">
          <input
            type="checkbox"
            required
            checked={agreed}
            onChange={(e) => {
              setAgreed(e.target.checked);
            }}
            className="mt-0.5 size-4 rounded border-input accent-[var(--nacre-lilac)]"
          />
          <span>
            I agree to the{' '}
            <Link
              href="/legal/terms"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Terms
            </Link>{' '}
            and{' '}
            <Link
              href="/legal/privacy"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Privacy policy
            </Link>
            .
          </span>
        </label>
        <Button
          type="submit"
          className="w-full"
          size="lg"
          variant="nacre"
          disabled={busy || !agreed}
        >
          {busy && <Loader2Icon className="animate-spin" />} Create account
        </Button>
      </form>
    </>
  );
}
