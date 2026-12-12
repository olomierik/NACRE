import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { addFacilitator, removeFacilitator, setFacilitatorEnabled } from '@/actions/facilitators';
import { FacilitatorForm } from '@/components/forms';
import {
  Badge,
  Button,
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
import { facilitatorStats } from '@/lib/queries';

export const metadata: Metadata = { title: 'Facilitators' };

const pct = (n: number) => `${(n * 100).toFixed(n >= 0.999 || n === 0 ? 0 : 1)}%`;

export default async function Facilitators({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role, project } = await requireProject(projectId);
  const [facilitators, stats] = await Promise.all([
    prisma.facilitator.findMany({
      where: { projectId },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    }),
    facilitatorStats(),
  ]);
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Facilitators"
        description="x402 facilitators verify and settle payments on-chain. The Smart Router scores each one on fee, recent success rate and latency, and fails over automatically."
      />

      <Card>
        <CardTitle>Network health (last hour)</CardTitle>
        <CardDescription>
          Observed by {BRAND} across all projects: what the router uses to pick a facilitator in
          real time.
        </CardDescription>
        {stats.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No observations in the last hour.</p>
        ) : (
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Facilitator</Th>
                <Th className="text-right">Calls</Th>
                <Th className="text-right">Success</Th>
                <Th className="text-right">Avg latency</Th>
                <Th className="text-right">p95 latency</Th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.facilitatorId}>
                  <Td className="font-mono text-xs">{s.facilitatorId}</Td>
                  <Td className="text-right tabular-nums">{s.samples.toLocaleString('en-US')}</Td>
                  <Td className="text-right tabular-nums">
                    <Badge
                      tone={
                        s.successRate >= 0.98
                          ? 'good'
                          : s.successRate >= 0.9
                            ? 'warning'
                            : 'critical'
                      }
                    >
                      {pct(s.successRate)}
                    </Badge>
                  </Td>
                  <Td className="text-right tabular-nums">{s.avgMs} ms</Td>
                  <Td className="text-right tabular-nums">{s.p95Ms} ms</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card>
        <CardTitle>This project&apos;s facilitators</CardTitle>
        <CardDescription>
          Used by hosted mode (the /facilitator endpoint) with the{' '}
          <strong>{project.routingStrategy}</strong> strategy (
          <Link href={`/projects/${projectId}/settings`} className="underline">
            change
          </Link>
          ). With none configured, {BRAND}&apos; defaults are used.
        </CardDescription>
        {facilitators.length > 0 ? (
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Id</Th>
                <Th>URL</Th>
                <Th className="text-right">Fee</Th>
                <Th className="text-right">Priority</Th>
                <Th>Auth</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {facilitators.map((f) => (
                <tr key={f.id} className={f.enabled ? undefined : 'opacity-60'}>
                  <Td>
                    <span className="font-medium">{f.name}</span>
                    <p className="font-mono text-xs text-muted-foreground">{f.slug}</p>
                  </Td>
                  <Td className="max-w-64">
                    <span className="block truncate font-mono text-xs" title={f.url}>
                      {f.url}
                    </span>
                  </Td>
                  <Td className="text-right tabular-nums text-xs">
                    ${f.feeFlatUsd ?? '0'} + {f.feeBps ?? 0} bps
                  </Td>
                  <Td className="text-right tabular-nums">{f.priority}</Td>
                  <Td>
                    {f.authEncrypted ? (
                      <Badge>encrypted header</Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">none</span>
                    )}
                  </Td>
                  <Td>
                    {editable ? (
                      <div className="flex justify-end gap-1">
                        <form
                          action={setFacilitatorEnabled.bind(null, projectId, f.id, !f.enabled)}
                        >
                          <Button variant="ghost" size="sm">
                            {f.enabled ? 'Disable' : 'Enable'}
                          </Button>
                        </form>
                        <form action={removeFacilitator.bind(null, projectId, f.id)}>
                          <Button variant="ghost" size="sm">
                            Remove
                          </Button>
                        </form>
                      </div>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : null}
        {editable ? (
          <div className="mt-5 border-t pt-5">
            <FacilitatorForm action={addFacilitator.bind(null, projectId)} />
          </div>
        ) : null}
      </Card>
    </div>
  );
}
