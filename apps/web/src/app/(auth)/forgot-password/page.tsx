'use client';

import { Loader2Icon } from 'lucide-react';
import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert, FormHeader } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createClient } from '@/lib/supabase/client';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    await createClient().auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setBusy(false);
    // Same message whether or not the account exists.
    setSent(true);
  }

  return (
    <>
      <FormHeader
        title="Reset your password"
        subtitle="We’ll email you a secure link to choose a new one."
      />
      {sent ? (
        <FormAlert kind="success">
          If an account exists for {email}, a reset link is on its way.
        </FormAlert>
      ) : (
        <form onSubmit={(e) => void onSubmit(e)} className="space-y-5">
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
          <Button type="submit" className="w-full" size="lg" disabled={busy}>
            {busy && <Loader2Icon className="animate-spin" />} Send reset link
          </Button>
        </form>
      )}
      <p className="mt-6 text-center text-sm text-muted-foreground">
        <Link href="/login" className="hover:text-foreground">
          Back to sign in
        </Link>
      </p>
    </>
  );
}
