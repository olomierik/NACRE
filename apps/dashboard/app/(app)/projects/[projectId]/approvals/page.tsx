import type { Metadata } from 'next';
import Link from 'next/link';
import { decideApproval } from '@/actions/vaults';
import { Badge, Button, Card, EmptyState, PageHeader, Table, Td, Th } from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { networkName, shortAddr, timeAgo, usd } from '@/lib/format';

export const metadata: Metadata = { title: 'Approvals' };

const TONE = {
  PENDING: 'warning',
  APPROVED: 'good',
  USED: 'info',
  REJECTED: 'critical',
  EXPIRED: 'neutral',
} as const;

export default async function Approvals({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const now = new Date();
  const rows = await prisma.paymentApproval.findMany({
    where: { projectId },
    include: { agent: { select: { name: true } }, vault: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Approvals"
        description="Payments above a vault's approval amount wait here. An approval is good for one matching payment within an hour."
      />
      {rows.length === 0 ? (
        <EmptyState title="Nothing to approve">
          Set “A person approves above” on a spending vault to route large payments here.
        </EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>Requested</Th>
                <Th>Agent</Th>
                <Th>Pays for</Th>
                <Th className="text-right">Amount</Th>
                <Th>Status</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => {
                const expired =
                  a.expiresAt <= now && (a.status === 'PENDING' || a.status === 'APPROVED');
                const status = expired ? 'EXPIRED' : a.status;
                return (
                  <tr key={a.id}>
                    <Td className="text-muted-foreground">{timeAgo(a.createdAt, now)}</Td>
                    <Td>
                      {a.agent.name}
                      <p className="text-xs text-muted-foreground">
                        <Link
                          href={`/projects/${projectId}/vaults/${a.vault.id}`}
                          className="hover:underline"
                        >
                          {a.vault.name}
                        </Link>
                      </p>
                    </Td>
                    <Td className="max-w-md">
                      <p className="truncate" title={a.url}>
                        {a.url}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        to {shortAddr(a.payTo)} on {networkName(a.network)}
                        {a.description ? ` · ${a.description}` : ''}
                      </p>
                    </Td>
                    <Td className="text-right tabular-nums">
                      {a.amountMicros === null
                        ? `${a.amount} units`
                        : usd(a.amountMicros, { exact: true })}
                    </Td>
                    <Td>
                      <Badge tone={TONE[status]}>{status.toLowerCase()}</Badge>
                    </Td>
                    <Td className="text-right">
                      {editable && status === 'PENDING' ? (
                        <div className="flex justify-end gap-2">
                          <form action={decideApproval.bind(null, projectId, a.id, 'approve')}>
                            <Button size="sm">Approve</Button>
                          </form>
                          <form action={decideApproval.bind(null, projectId, a.id, 'reject')}>
                            <Button size="sm" variant="outline">
                              Reject
                            </Button>
                          </form>
                        </div>
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
