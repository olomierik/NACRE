import { signOut } from '@/auth';
import { Button } from '@/components/ui';

export function UserMenu({ email }: { email: string | null }) {
  return (
    <form
      className="flex items-center gap-3"
      action={async () => {
        'use server';
        await signOut({ redirectTo: '/' });
      }}
    >
      {email ? <span className="truncate text-sm text-muted-foreground">{email}</span> : null}
      <Button variant="ghost" size="sm">
        Sign out
      </Button>
    </form>
  );
}
