import { AppShell } from '@/components/app-shell';
import { requireProject } from '@/lib/access';

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { project } = await requireProject(projectId);
  return (
    <AppShell projectId={projectId} projectName={project.name}>
      <div className="app-dark min-h-screen">
        <main className="mx-auto max-w-6xl min-w-0 px-6 py-8">{children}</main>
      </div>
    </AppShell>
  );
}
