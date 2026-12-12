import { OpenProject } from '@/components/desk-context';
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
    <div className="app-dark min-h-screen">
      <OpenProject id={project.id} name={project.name} />
      <main className="mx-auto max-w-6xl min-w-0 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </div>
  );
}
