import type { Metadata } from 'next';
import { createApiKey, revokeApiKey } from '@/actions/keys';
import { CreateKeyForm } from '@/components/forms';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo } from '@/lib/format';

export const metadata: Metadata = { title: 'API keys' };

export default async function Keys({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const [keys, agents] = await Promise.all([
    prisma.apiKey.findMany({
      where: { projectId },
      include: { agent: { select: { name: true } } },
      orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
    }),
    prisma.agent.findMany({
      where: { projectId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="API keys"
        description="Server keys (ap_sk_) go in your paid API's middleware. Agent keys (ap_ak_) go in one agent's runtime. Keys are shown once and stored only as a hash."
      />
      {editable ? (
        <Card>
          <CardTitle>Create a key</CardTitle>
          <CardDescription>
            Keep keys in environment variables or a secret manager, never in code or the browser.
          </CardDescription>
          <div className="mt-4">
            <CreateKeyForm action={createApiKey.bind(null, projectId)} agents={agents} />
          </div>
        </Card>
      ) : null}
      {keys.length === 0 ? (
        <EmptyState title="No keys yet" />
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>Name</Th>
                <Th>Type</Th>
                <Th>Key</Th>
                <Th>Created</Th>
                <Th>Last used</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} className={k.revokedAt ? 'opacity-60' : undefined}>
                  <Td>{k.name}</Td>
                  <Td>
                    <Badge tone={k.kind === 'SERVER' ? 'neutral' : 'info'}>
                      {k.kind === 'SERVER' ? 'server' : `agent: ${k.agent?.name ?? 'deleted'}`}
                    </Badge>
                  </Td>
                  <Td className="font-mono text-xs">{k.prefix}…</Td>
                  <Td className="text-muted-foreground">{timeAgo(k.createdAt)}</Td>
                  <Td className="text-muted-foreground">
                    {k.lastUsedAt ? timeAgo(k.lastUsedAt) : 'never'}
                  </Td>
                  <Td className="text-right">
                    {k.revokedAt ? (
                      <Badge>revoked {timeAgo(k.revokedAt)}</Badge>
                    ) : editable ? (
                      <form action={revokeApiKey.bind(null, projectId, k.id)}>
                        <Button variant="ghost" size="sm">
                          Revoke
                        </Button>
                      </form>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
