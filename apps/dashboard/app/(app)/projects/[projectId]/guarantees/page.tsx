import { parseGuaranteeTerms } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { createGuarantee, saveProvider } from '@/actions/guarantees';
import { NewGuaranteeForm, ProviderForm } from '@/components/guarantees/provider-forms';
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
import { canEdit, requireProject } from '@/lib/access';
import { bondedChain } from '@/lib/bonded';
import { prisma } from '@/lib/db';
import { usd } from '@/lib/format';
import { STATUS_TEXT, STATUS_TONE } from '@/lib/guarantee-status';

export const metadata: Metadata = { title: 'Guarantees' };

export default async function Guarantees({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const editable = canEdit(role);
  const provider = await prisma.provider.findUnique({
    where: { projectId },
    include: { guarantees: { orderBy: { createdAt: 'asc' } } },
  });
  const guarantees = provider?.guarantees ?? [];
  const locked = guarantees.some((g) => g.onchainId !== null);
  const configured = bondedChain() !== null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Guarantees"
        description="Back your paid API with a USDC bond on Base. Buyers see the bonded badge and pay with confidence; when an epoch breaks your promise, the bond pays them a multiple of what they spent."
      />

      {!configured ? (
        <Card>
          <CardDescription>
            The guarantee contracts are not configured on this dashboard yet, so drafts can be saved
            but not registered. Set the BONDED_* variables to the Base Sepolia deployment.
          </CardDescription>
        </Card>
      ) : null}

      {editable ? (
        <Card>
          <CardTitle>Provider profile</CardTitle>
          <CardDescription>
            Shown on your reliability pages. The bond owner wallet registers guarantees and owns the
            bond; it never needs to hold your API&rsquo;s receipt-signing key.
          </CardDescription>
          <div className="mt-4">
            <ProviderForm
              action={saveProvider.bind(null, projectId)}
              provider={provider}
              locked={locked}
            />
          </div>
        </Card>
      ) : null}

      {guarantees.length === 0 ? (
        <EmptyState title="No guarantees yet">
          See how others present theirs in the{' '}
          <Link href="/guarantees" className="underline">
            bonded API directory
          </Link>
          .
        </EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>API</Th>
                <Th>Promise</Th>
                <Th>Bond</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {guarantees.map((g) => {
                const t = parseGuaranteeTerms(g.terms);
                return (
                  <tr key={g.id}>
                    <Td>
                      <Link
                        href={`/projects/${projectId}/guarantees/${g.id}`}
                        className="font-medium hover:underline"
                      >
                        {g.name}
                      </Link>
                      <p className="max-w-xs truncate font-mono text-xs text-muted-foreground">
                        {g.method} {g.endpointUrl}
                      </p>
                    </Td>
                    <Td className="text-xs">
                      {(t.uptimeTargetBps / 100).toString()}% up · p95 ≤ {t.p95LatencyMs} ms ·{' '}
                      {t.payoutMultiple}× payout
                    </Td>
                    <Td className="tabular-nums">
                      {usd(g.bondMicros)}{' '}
                      <span className="text-xs text-muted-foreground">/ min ${t.minBondUsd}</span>
                    </Td>
                    <Td>
                      <Badge tone={STATUS_TONE[g.status]}>{STATUS_TEXT[g.status]}</Badge>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}

      {editable && provider ? (
        <Card>
          <CardTitle>New guarantee</CardTitle>
          <CardDescription>
            Saved as a draft first. Terms are locked per epoch: later changes take effect from the
            next epoch, and the epoch length never changes.
          </CardDescription>
          <div className="mt-4">
            <NewGuaranteeForm action={createGuarantee.bind(null, projectId)} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
