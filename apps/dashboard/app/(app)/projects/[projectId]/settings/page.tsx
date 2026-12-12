import type { Metadata } from 'next';
import { updateProject } from '@/actions/projects';
import { ProjectSettingsForm } from '@/components/forms';
import {
  Badge,
  Card,
  CardDescription,
  CardTitle,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo } from '@/lib/format';

export const metadata: Metadata = { title: 'Settings' };

export default async function Settings({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role, project } = await requireProject(projectId);
  const [members, events] = await Promise.all([
    prisma.projectMember.findMany({
      where: { projectId },
      include: { user: { select: { id: true, email: true, name: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.auditEvent.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: 50 }),
  ]);
  const who = new Map(members.map((m) => [m.userId, m.user.email ?? m.user.name ?? m.userId]));

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" />
      <Card>
        <CardTitle>Project</CardTitle>
        <CardDescription>
          Payout addresses are defaults for paid routes that do not set their own.
        </CardDescription>
        <div className="mt-4">
          <ProjectSettingsForm
            action={updateProject.bind(null, projectId)}
            project={project}
            disabled={!canEdit(role)}
          />
        </div>
      </Card>

      <Card>
        <CardTitle>Members</CardTitle>
        <Table className="mt-3">
          <thead>
            <tr>
              <Th>User</Th>
              <Th>Role</Th>
              <Th>Joined</Th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.userId}>
                <Td>{m.user.email ?? m.user.name}</Td>
                <Td>
                  <Badge>{m.role.toLowerCase()}</Badge>
                </Td>
                <Td className="text-muted-foreground">{timeAgo(m.createdAt)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card>
        <CardTitle>Audit log</CardTitle>
        <CardDescription>The last 50 changes made from the dashboard.</CardDescription>
        <Table className="mt-3">
          <thead>
            <tr>
              <Th>When</Th>
              <Th>Who</Th>
              <Th>Action</Th>
              <Th>Target</Th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap text-muted-foreground">{timeAgo(e.createdAt)}</Td>
                <Td>{who.get(e.actor) ?? e.actor}</Td>
                <Td className="font-mono text-xs">{e.action}</Td>
                <Td className="font-mono text-xs text-muted-foreground">{e.target ?? ''}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}
