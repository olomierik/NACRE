import { Wallet } from 'lucide-react';
import { signOut } from '@/auth';
import { Button } from '@/components/ui';

const WALLET = /^0x[0-9a-fA-F]{40}$/;

/** Shows the connected wallet (or a dev email) and a disconnect button. */
export function UserMenu({ email, name }: { email: string | null; name?: string | null }) {
  const who = email ?? name ?? null;
  const isWallet = who !== null && WALLET.test(who);
  return (
    <form
      className="flex items-center gap-3"
      action={async () => {
        'use server';
        await signOut({ redirectTo: '/' });
      }}
    >
      {who ? (
        <span
          className="flex items-center gap-1.5 truncate font-mono text-sm text-muted-foreground"
          title={who}
        >
          {isWallet ? <Wallet className="size-3.5" aria-hidden /> : null}
          {isWallet ? `${who.slice(0, 6)}…${who.slice(-4)}` : who}
        </span>
      ) : null}
      <Button variant="ghost" size="sm">
        {isWallet ? 'Disconnect' : 'Sign out'}
      </Button>
    </form>
  );
}
