import { auth, signOut } from '@/auth';
import { AppSidebar } from '@/components/app-sidebar';

/** Left sidebar + content. Every page uses it, signed in or not. */
export async function AppShell({
  children,
  projectId,
  projectName,
}: {
  children: React.ReactNode;
  projectId?: string;
  projectName?: string;
}) {
  const session = await auth();
  const account = session?.user.id ? (session.user.name ?? session.user.email ?? null) : null;
  return (
    <div className="min-h-screen bg-[#04060c]">
      <AppSidebar
        account={account}
        projectId={projectId}
        projectName={projectName}
        signOut={async () => {
          'use server';
          await signOut({ redirectTo: '/' });
        }}
      />
      <div className="md:pl-60">{children}</div>
    </div>
  );
}
