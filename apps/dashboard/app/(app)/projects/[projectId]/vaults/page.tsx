import { vaultPhase, marketLogo } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { createVault } from '@/actions/vaults';
import {
  Badge,
  Card,
  CardDescription,
  CardTitle,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { NewVaultForm } from '@/components/vault-forms';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo } from '@/lib/format';

export const metadata: Metadata = { title: 'Vaults' };

const PHASE_TONE = { draft: 'neutral', sealed: 'good', ended: 'info' } as const;

export default async function Vaults({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const [vaults, agents, markets] = await Promise.all([
    prisma.vault.findMany({
      where: { projectId },
      include: { agent: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    prisma.agent.findMany({
      where: { projectId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.market.findMany({
      where: { enabled: true },
      select: { symbol: true, name: true, kind: true },
      orderBy: [{ kind: 'desc' }, { symbol: 'asc' }],
    }),
  ]);
  const now = new Date();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Vaults"
        description="Rules you lock for a set time. While sealed, nobody can loosen them: not the agent, not a leaked key, not you."
      />
      {vaults.length === 0 ? (
        <EmptyState title="No vaults yet">
          Create a spending vault for an agent that buys APIs, or a trading vault for an agent that
          trades.
        </EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>Vault</Th>
                <Th>Type</Th>
                <Th>Agent</Th>
                <Th>Status</Th>
                <Th>Sealed until</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody>
              {vaults.map((v) => {
                const phase = vaultPhase(v, now);
                return (
                  <tr key={v.id}>
                    <Td>
                      <Link
                        href={`/projects/${projectId}/vaults/${v.id}`}
                        className="font-medium hover:underline"
                      >
                        {v.name}
                      </Link>
                    </Td>
                    <Td>{v.kind === 'SPEND' ? 'Spending' : 'Trading (paper)'}</Td>
                    <Td>{v.agent.name}</Td>
                    <Td>
                      <Badge tone={PHASE_TONE[phase]}>{phase}</Badge>
                      {v.haltedAt && phase === 'sealed' ? (
                        <Badge tone="critical" className="ml-1">
                          halted
                        </Badge>
                      ) : null}
                    </Td>
                    <Td className="whitespace-nowrap tabular-nums text-muted-foreground">
                      {v.sealedUntil ? v.sealedUntil.toUTCString().replace(' GMT', ' UTC') : '—'}
                    </Td>
                    <Td className="text-muted-foreground">{timeAgo(v.createdAt, now)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
      {canEdit(role) ? (
        <Card>
          <CardTitle>New vault</CardTitle>
          <CardDescription>
            {agents.length === 0
              ? 'Create an agent first.'
              : 'Start as a draft, test it, then seal it.'}
          </CardDescription>
          <div className="mt-4">
            <NewVaultForm
              action={createVault.bind(null, projectId)}
              agents={agents}
              markets={markets.map((m) => ({ ...m, logo: marketLogo(m.symbol) }))}
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
