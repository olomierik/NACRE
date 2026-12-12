import type { Metadata } from 'next';
import Link from 'next/link';
import { createAgent } from '@/actions/agents';
import { CreateAgentForm } from '@/components/forms';
import { Badge, Card, CardTitle, EmptyState, PageHeader, Table, Td, Th } from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo, usd } from '@/lib/format';
import { tightestLimit, viewPolicy } from '@/lib/policies';

export const metadata: Metadata = { title: 'Agents' };

export default async function Agents({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const since = new Date(Date.now() - 86_400_000);
  const [agents, spent] = await Promise.all([
    prisma.agent.findMany({
      where: { projectId },
      include: { policies: true, _count: { select: { apiKeys: { where: { revokedAt: null } } } } },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.payment.groupBy({
      by: ['agentId'],
      where: {
        projectId,
        direction: 'OUTBOUND',
        status: { in: ['AUTHORIZED', 'SETTLED'] },
        createdAt: { gte: since },
      },
      _sum: { amountMicros: true },
      _max: { createdAt: true },
    }),
  ]);
  const spentBy = new Map(spent.map((s) => [s.agentId, s]));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agents"
        description="Each agent gets its own key, budget and policies, and can be paused at any time."
      />
      {agents.length === 0 ? (
        <EmptyState title="No agents yet">Create one below, then give it an agent key.</EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>Agent</Th>
                <Th>Status</Th>
                <Th className="text-right">Spent (24h)</Th>
                <Th className="text-right">Daily budget</Th>
                <Th>Keys</Th>
                <Th>Last payment</Th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => {
                const s = spentBy.get(a.id);
                const daily = tightestLimit(a.policies.map(viewPolicy), 'daily');
                return (
                  <tr key={a.id}>
                    <Td>
                      <Link
                        href={`/projects/${projectId}/agents/${a.id}`}
                        className="font-medium hover:underline"
                      >
                        {a.name}
                      </Link>
                      {a.description ? (
                        <p className="text-xs text-muted-foreground">{a.description}</p>
                      ) : null}
                    </Td>
                    <Td>
                      <Badge tone={a.status === 'ACTIVE' ? 'good' : 'warning'}>
                        {a.status.toLowerCase()}
                      </Badge>
                    </Td>
                    <Td className="text-right tabular-nums">{usd(s?._sum.amountMicros ?? 0n)}</Td>
                    <Td className="text-right tabular-nums">
                      {daily === undefined ? 'none' : usd(daily)}
                    </Td>
                    <Td>{a._count.apiKeys}</Td>
                    <Td className="text-muted-foreground">
                      {s?._max.createdAt ? timeAgo(s._max.createdAt) : '—'}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
      {canEdit(role) ? (
        <Card>
          <CardTitle>New agent</CardTitle>
          <div className="mt-4">
            <CreateAgentForm action={createAgent.bind(null, projectId)} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
