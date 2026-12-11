import type { Metadata } from 'next';
import Link from 'next/link';
import { createProject } from '@/actions/projects';
import { CreateProjectForm } from '@/components/forms';
import { Badge, Card, CardTitle, EmptyState } from '@/components/ui';
import { AppShell } from '@/components/app-shell';
import { requireUser } from '@/lib/access';
import { prisma } from '@/lib/db';

export const metadata: Metadata = { title: 'Projects' };

export default async function Projects() {
  const user = await requireUser();
  const memberships = await prisma.projectMember.findMany({
    where: { userId: user.id },
    include: { project: { include: { _count: { select: { agents: true } } } } },
    orderBy: { createdAt: 'asc' },
  });

  return (
    <AppShell>
      <div className="app-dark min-h-screen">
        <main className="mx-auto max-w-4xl px-6 py-10">
          <div className="mb-8 flex items-center justify-between">
            <h1 className="text-xl font-semibold">Projects</h1>
          </div>
          {memberships.length === 0 ? (
            <EmptyState title="No projects yet">
              A project holds your agents, paid endpoints, keys, policies and webhooks.
            </EmptyState>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {memberships.map((m) => (
                <li key={m.projectId}>
                  <Link
                    href={`/projects/${m.projectId}`}
                    className="block rounded-lg border bg-card p-4 transition-colors hover:border-primary"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{m.project.name}</span>
                      <Badge>{m.role.toLowerCase()}</Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {m.project._count.agents} agent{m.project._count.agents === 1 ? '' : 's'}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Card className="mt-8">
            <CardTitle>New project</CardTitle>
            <div className="mt-4">
              <CreateProjectForm action={createProject} />
            </div>
          </Card>
        </main>
      </div>
    </AppShell>
  );
}
