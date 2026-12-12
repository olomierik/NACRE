import type { Erc8004Identity } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { deleteAgent, setAgentPaused } from '@/actions/agents';
import { createApiKey, revokeApiKey } from '@/actions/keys';
import { CreateKeyForm, PauseForm } from '@/components/forms';
import { AgentIdentityCard } from '@/components/agent-identity';
import { PaymentTable } from '@/components/payment-table';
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
import { shortAddr, timeAgo, usd } from '@/lib/format';
import { toFeed } from '@/lib/payments';
import { tightestLimit, viewPolicy } from '@/lib/policies';
import { agentUsage, PAYMENT_SELECT } from '@/lib/queries';

export const metadata: Metadata = { title: 'Agent' };

const PERIODS = [
  { key: 'hourly', label: 'Last hour' },
  { key: 'daily', label: 'Last 24 hours' },
  { key: 'weekly', label: 'Last 7 days' },
  { key: 'monthly', label: 'Last 30 days' },
  { key: 'total', label: 'Lifetime' },
] as const;

export default async function AgentDetail({
  params,
}: {
  params: Promise<{ projectId: string; agentId: string }>;
}) {
  const { projectId, agentId } = await params;
  const { role } = await requireProject(projectId);
  const agent = await prisma.agent.findFirst({
    where: { id: agentId, projectId },
    include: {
      policies: { orderBy: { createdAt: 'asc' } },
      apiKeys: { orderBy: { createdAt: 'desc' } },
    },
  });
  if (!agent) notFound();
  const [usage, projectPolicies, recent] = await Promise.all([
    agentUsage(projectId, agentId),
    prisma.policy.findMany({ where: { projectId, agentId: null, enabled: true } }),
    prisma.payment.findMany({
      where: { projectId, agentId },
      select: PAYMENT_SELECT,
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ]);
  const policies = agent.policies.map(viewPolicy);
  const editable = canEdit(role);
  const paused = agent.status === 'PAUSED';

  return (
    <div className="space-y-6">
      <PageHeader
        title={agent.name}
        {...(agent.description ? { description: agent.description } : {})}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={paused ? 'warning' : 'good'}>{agent.status.toLowerCase()}</Badge>
            {agent.walletAddress ? (
              <span className="font-mono text-xs text-muted-foreground" title={agent.walletAddress}>
                {shortAddr(agent.walletAddress)}
              </span>
            ) : null}
          </div>
        }
      />

      {editable ? (
        <Card>
          {paused ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle>Paused</CardTitle>
                <CardDescription>
                  Every payment is refused while paused
                  {agent.pausedReason ? `: ${agent.pausedReason}` : '.'}
                  {agent.pausedAt ? ` Since ${timeAgo(agent.pausedAt)}.` : ''}
                </CardDescription>
              </div>
              <form action={setAgentPaused.bind(null, projectId, agentId, false)}>
                <Button>Resume agent</Button>
              </form>
            </div>
          ) : (
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <CardTitle>Kill switch</CardTitle>
                <CardDescription>
                  Pausing refuses every new payment immediately, server-side.
                </CardDescription>
              </div>
              <PauseForm action={setAgentPaused.bind(null, projectId, agentId, true)} />
            </div>
          )}
        </Card>
      ) : null}

      <Card>
        <CardTitle>Spend against budget</CardTitle>
        <CardDescription>
          Authorized and settled payments in each rolling window. Limits are the tightest of this
          agent&apos;s policies; project-wide policies apply on top.
        </CardDescription>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {PERIODS.map((p) => {
            const spent = usage.spentMicros[p.key] ?? 0n;
            const limit = tightestLimit(policies, p.key);
            const pct = limit
              ? Math.min(100, Number((spent * 10000n) / (limit === 0n ? 1n : limit)) / 100)
              : 0;
            return (
              <div key={p.key}>
                <p className="text-xs text-muted-foreground">{p.label}</p>
                <p className="mt-1 text-lg font-semibold tabular-nums">{usd(spent)}</p>
                <p className="text-xs text-muted-foreground">
                  {limit === undefined ? 'no limit' : `of ${usd(limit)}`}
                </p>
                {limit !== undefined ? (
                  <div
                    className="mt-2 h-1.5 w-full rounded-full bg-muted"
                    role="meter"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${p.label} budget used`}
                  >
                    <div
                      className={`h-1.5 rounded-full ${pct >= 90 ? 'bg-critical' : pct >= 70 ? 'bg-warning' : 'bg-series-out'}`}
                      style={{ width: `${String(pct)}%` }}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <div className="flex items-center justify-between">
          <CardTitle>Policies</CardTitle>
          <Link
            href={`/projects/${projectId}/policies?agent=${agentId}`}
            className="text-sm underline"
          >
            {editable ? 'Add or edit policies' : 'View policies'}
          </Link>
        </div>
        {policies.length === 0 && projectPolicies.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            No policies: only the SDK&apos;s local per-request cap limits this agent.
          </p>
        ) : null}
        <ul className="mt-3 space-y-3">
          {policies.map((p) => (
            <li key={p.id} className="rounded-md border p-3">
              <p className="text-sm font-medium">
                {p.name} {p.enabled ? null : <Badge>disabled</Badge>}
              </p>
              <ul className="mt-1 list-disc pl-5 text-sm text-muted-foreground">
                {p.summary.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {projectPolicies.length > 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Plus {projectPolicies.length} project-wide polic
            {projectPolicies.length === 1 ? 'y' : 'ies'}.
          </p>
        ) : null}
      </Card>

      <Card>
        <CardTitle>Agent keys</CardTitle>
        <CardDescription>
          Give one key to this agent&apos;s runtime. It can only authorize payments for this agent.
        </CardDescription>
        <Table className="mt-3">
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Key</Th>
              <Th>Created</Th>
              <Th>Last used</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {agent.apiKeys.map((k) => (
              <tr key={k.id}>
                <Td>{k.name}</Td>
                <Td className="font-mono text-xs">{k.prefix}…</Td>
                <Td className="text-muted-foreground">{timeAgo(k.createdAt)}</Td>
                <Td className="text-muted-foreground">
                  {k.lastUsedAt ? timeAgo(k.lastUsedAt) : 'never'}
                </Td>
                <Td className="text-right">
                  {k.revokedAt ? (
                    <Badge>revoked</Badge>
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
        {editable ? (
          <div className="mt-4">
            <CreateKeyForm
              action={createApiKey.bind(null, projectId)}
              agents={[]}
              fixedAgentId={agentId}
            />
          </div>
        ) : null}
      </Card>

      <Card>
        <div className="flex items-center justify-between">
          <CardTitle>Recent payments</CardTitle>
          <Link
            href={`/projects/${projectId}/transactions?agent=${agentId}`}
            className="text-sm underline"
          >
            Live feed
          </Link>
        </div>
        <div className="mt-3">
          {recent.length ? (
            <PaymentTable payments={recent.map(toFeed)} />
          ) : (
            <p className="text-sm text-muted-foreground">No payments yet.</p>
          )}
        </div>
      </Card>

      <AgentIdentityCard
        projectId={projectId}
        agentId={agentId}
        publicSlug={agent.publicSlug}
        erc8004={agent.erc8004 as Erc8004Identity | null}
        editable={editable}
      />

      {editable ? (
        <Card className="border-critical/40">
          <CardTitle>Delete agent</CardTitle>
          <CardDescription>
            Removes the agent, its policies and keys. Its payment history stays, without the agent
            link.
          </CardDescription>
          <form action={deleteAgent.bind(null, projectId, agentId)} className="mt-3">
            <Button variant="destructive">Delete {agent.name}</Button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
