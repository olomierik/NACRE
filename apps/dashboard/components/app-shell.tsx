import { signOut } from '@/auth';
import { AppSidebar } from '@/components/app-sidebar';
import { DeskProvider } from '@/components/desk-context';
import { currentSession } from '@/lib/access';

/**
 * Left sidebar + content, signed in or not. Used once, by the (app) layout, so the sidebar
 * stays on screen while a page loads.
 */
export async function AppShell({ children }: { children: React.ReactNode }) {
  const session = await currentSession();
  const account = session?.user.id ? (session.user.name ?? session.user.email ?? null) : null;
  return (
    <DeskProvider account={account}>
      <div className="min-h-screen bg-[#04060c]">
        <AppSidebar
          account={account}
          signOut={async () => {
            'use server';
            await signOut({ redirectTo: '/' });
          }}
        />
        {/* Room for the tab bar on phones, and for the notch when held sideways. */}
        <div className="pr-[env(safe-area-inset-right)] pb-[calc(4rem+env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] md:pb-0 md:pl-60">
          {children}
        </div>
      </div>
    </DeskProvider>
  );
}
