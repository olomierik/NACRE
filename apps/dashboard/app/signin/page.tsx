import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { auth, devLoginEnabled, githubEnabled, signIn } from '@/auth';
import { Button, Card, CardDescription, CardTitle, Input, Label } from '@/components/ui';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await auth();
  if (session?.user.id) redirect('/projects');
  const { error } = await searchParams;

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6">
      <Card>
        <CardTitle>Sign in to AetherPay</CardTitle>
        <CardDescription>Manage projects, agents, policies and payments.</CardDescription>
        {error ? (
          <p role="alert" className="mt-4 text-sm text-critical">
            Sign-in failed. Try again.
          </p>
        ) : null}
        <div className="mt-6 space-y-4">
          {githubEnabled ? (
            <form
              action={async () => {
                'use server';
                await signIn('github', { redirectTo: '/projects' });
              }}
            >
              <Button className="w-full">Continue with GitHub</Button>
            </form>
          ) : null}
          {devLoginEnabled ? (
            <form
              className="space-y-2"
              action={async (form: FormData) => {
                'use server';
                await signIn('dev', { email: form.get('email'), redirectTo: '/projects' });
              }}
            >
              <Label htmlFor="email">Email (development login, no password)</Label>
              <Input id="email" name="email" type="email" required placeholder="you@example.com" />
              <Button variant="outline" className="w-full">
                Dev sign-in
              </Button>
            </form>
          ) : null}
          {!githubEnabled && !devLoginEnabled ? (
            <p className="text-sm text-muted-foreground">
              No sign-in method is configured. Set AUTH_GITHUB_ID and AUTH_GITHUB_SECRET, or
              AUTH_DEV_LOGIN=true for local development.
            </p>
          ) : null}
        </div>
      </Card>
    </main>
  );
}
