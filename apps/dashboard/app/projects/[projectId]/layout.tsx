import Link from 'next/link';
import { ProjectNav } from '@/components/nav';
import { UserMenu } from '@/components/user-menu';
import { requireProject } from '@/lib/access';

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { project, user } = await requireProject(projectId);
  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b px-6 py-3">
        <div className="flex items-center gap-2 text-sm">
          <Link href="/projects" className="font-semibold">
            AetherPay
          </Link>
          <span className="text-muted-foreground">/</span>
          <span className="font-medium">{project.name}</span>
        </div>
        <UserMenu email={user.email} name={user.name} />
      </header>
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-6 py-6 md:flex-row">
        <aside className="md:w-48 md:shrink-0">
          <ProjectNav projectId={projectId} />
        </aside>
        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
