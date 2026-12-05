'use client';

import { Loader2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert, FormHeader } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PASSWORD_MIN_LENGTH, passwordProblem } from '@/lib/password';
import { createClient } from '@/lib/supabase/client';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    const problem = passwordProblem(password);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const { error: err } = await createClient().auth.updateUser({ password });
    setBusy(false);
    if (err) {
      setError(
        err.code === 'insufficient_aal'
          ? 'Verify your 2FA code first: sign in again, then change your password.'
          : 'Your reset link may have expired. Request a new one.',
      );
      return;
    }
    router.replace('/dashboard');
    router.refresh();
  }

  return (
    <>
      <FormHeader title="Choose a new password" />
      <form onSubmit={(e) => void onSubmit(e)} className="space-y-5">
        {error && <FormAlert>{error}</FormAlert>}
        <Field id="password" label="New password">
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
        </Field>
        <Button type="submit" className="w-full" size="lg" variant="nacre" disabled={busy}>
          {busy && <Loader2Icon className="animate-spin" />} Update password
        </Button>
      </form>
    </>
  );
}
