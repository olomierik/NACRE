import { signOut } from '@/auth';
import { PhoneNav } from '@/components/app-sidebar';
import { DeskProvider } from '@/components/desk-context';
import { InstallApp } from '@/components/install-app';
import { SiteFooter } from '@/components/site/footer';
import { SiteHeader } from '@/components/site/header';
import { currentSession } from '@/lib/access';

/** Public pages: a top menu and a footer. The app's own pages have the sidebar instead. */
export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const session = await currentSession();
  const account = session?.user.id ? (session.user.name ?? session.user.email ?? null) : null;
  return (
    <DeskProvider account={account}>
      <div
        className={`landing min-h-screen overflow-x-clip ${account ? 'pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0' : ''}`}
      >
        <SiteHeader signedIn={account !== null} />
        {children}
        <SiteFooter />
        {account ? (
          <PhoneNav
            account={account}
            signOut={async () => {
              'use server';
              await signOut({ redirectTo: '/' });
            }}
          />
        ) : (
          <InstallApp variant="card" />
        )}
      </div>
    </DeskProvider>
  );
}
