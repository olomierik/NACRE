import { getChain, microsToDecimal } from '@aetherpay/core';
import { creditBalance, skillLimitsFor, spentTodayMicros } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { confirmTopUp, disconnect, saveLimits } from '@/actions/skills';
import { CopyField, CreditTopUp, LimitsForm, type PayChain } from '@/components/skill-forms';
import {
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
import { treasuryAddress } from '@/lib/plan';
import { CONNECTOR_URL } from '@/lib/skills';

export const metadata: Metadata = { title: 'Connect Claude' };

function payChains(): PayChain[] {
  return [8453, 42161].flatMap((id) => {
    const c = getChain(`eip155:${String(id)}`);
    return c ? [{ chainId: id, name: c.name, usdc: c.usdc.address }] : [];
  });
}

const CLIENTS = [
  {
    name: 'Claude (claude.ai, desktop and mobile)',
    steps:
      'Settings → Connectors → Add custom connector. Paste the link, click Add, then Connect and approve here.',
  },
  {
    name: 'Claude Code',
    steps: `Run: claude mcp add --transport http privex-skills ${CONNECTOR_URL} — then /mcp to sign in.`,
  },
  {
    name: 'ChatGPT, Cursor and other MCP apps',
    steps: 'Add a remote MCP server with this link. The app opens this site to approve it.',
  },
  {
    name: 'Browser extension',
    steps: 'Install the Privex Skills extension and click Connect in its side panel.',
  },
];

export default async function Connect({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const now = new Date();
  const [balance, connections, recent] = await Promise.all([
    creditBalance(prisma, projectId),
    prisma.agent.findMany({
      where: { projectId, apiKeys: { some: { oauthClientId: { not: null } } } },
      include: {
        apiKeys: {
          where: { oauthClientId: { not: null } },
          orderBy: { createdAt: 'desc' },
          select: { revokedAt: true, lastUsedAt: true, createdAt: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.skillRun.findMany({
      where: { buyerProjectId: projectId },
      orderBy: { createdAt: 'desc' },
      take: 15,
      include: { skill: { select: { slug: true, name: true } }, agent: { select: { name: true } } },
    }),
  ]);
  const rows = await Promise.all(
    connections.map(async (a) => ({
      agent: a,
      active: a.apiKeys.some((k) => !k.revokedAt),
      lastUsed: a.apiKeys.map((k) => k.lastUsedAt).find(Boolean) ?? null,
      limits: await skillLimitsFor(prisma, a.id),
      spent: await spentTodayMicros(prisma, a.id, now),
    })),
  );
  const treasury = treasuryAddress();
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Connect Claude"
        description="One link gives Claude every skill in the marketplace. Claude finds the right one, tries it and pays for it from this project's credit, within the limits you set."
        actions={
          <Link href="/skills" className="text-sm underline">
            Browse skills
          </Link>
        }
      />

      <Card>
        <CardTitle>Your connector link</CardTitle>
        <CardDescription>
          The same link for everyone; signing in ties it to this project.
        </CardDescription>
        <div className="mt-3">
          <CopyField value={CONNECTOR_URL} />
        </div>
        <ul className="mt-4 space-y-2 text-sm">
          {CLIENTS.map((c) => (
            <li key={c.name}>
              <span className="font-medium">{c.name}:</span>{' '}
              <span className="text-muted-foreground">{c.steps}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card>
        <CardTitle>Credit: ${microsToDecimal(balance)}</CardTitle>
        <CardDescription>
          Paid skills are charged here, only when a run succeeds. Free tries and free skills cost
          nothing.
        </CardDescription>
        {editable ? (
          <div className="mt-4">
            {treasury ? (
              <CreditTopUp
                action={confirmTopUp.bind(null, projectId)}
                chains={payChains()}
                treasury={treasury}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Top-ups open soon. Free skills and free tries work now.
              </p>
            )}
          </div>
        ) : null}
      </Card>

      <Card className="p-0">
        <div className="p-5 pb-2">
          <CardTitle>Connected apps</CardTitle>
          <CardDescription>
            Each app has its own spending limits. Disconnecting revokes its access at once.
          </CardDescription>
        </div>
        {rows.length === 0 ? (
          <div className="p-5">
            <EmptyState title="Nothing connected yet">
              Add the link above in Claude to start.
            </EmptyState>
          </div>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>App</Th>
                <Th>Spent today</Th>
                <Th>Limits</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.agent.id}>
                  <Td>
                    <p className="font-medium">{r.agent.name.replace(' (connected app)', '')}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.active ? 'connected' : 'disconnected'}
                      {r.lastUsed ? ` · last used ${r.lastUsed.toUTCString().slice(5, 22)}` : ''}
                    </p>
                  </Td>
                  <Td className="font-mono">${microsToDecimal(r.spent)}</Td>
                  <Td>
                    {editable ? (
                      <LimitsForm
                        action={saveLimits.bind(null, projectId, r.agent.id)}
                        dailyUsd={microsToDecimal(r.limits.dailyCapMicros)}
                        perRunUsd={microsToDecimal(r.limits.maxPerRunMicros)}
                      />
                    ) : (
                      <span className="font-mono text-xs">
                        ${microsToDecimal(r.limits.dailyCapMicros)}/day · $
                        {microsToDecimal(r.limits.maxPerRunMicros)}/run
                      </span>
                    )}
                  </Td>
                  <Td>
                    {editable && r.active ? (
                      <form action={disconnect.bind(null, projectId, r.agent.id)}>
                        <Button size="sm" variant="outline">
                          Disconnect
                        </Button>
                      </form>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {recent.length ? (
        <Card className="p-0">
          <div className="p-5 pb-2">
            <CardTitle>Recent skill use</CardTitle>
          </div>
          <Table>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Skill</Th>
                <Th>From</Th>
                <Th>Result</Th>
                <Th>Cost</Th>
              </tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id}>
                  <Td className="text-xs">{r.createdAt.toUTCString().slice(5, 22)}</Td>
                  <Td>
                    <Link className="underline" href={`/skills/${r.skill.slug}`}>
                      {r.skill.name}
                    </Link>
                  </Td>
                  <Td className="text-xs">
                    {r.agent?.name.replace(' (connected app)', '') ?? r.channel}
                  </Td>
                  <Td className="text-xs">
                    {r.ok ? (r.mode === 'READ' ? 'read' : 'ok') : (r.error ?? 'failed')}
                  </Td>
                  <Td className="font-mono text-xs">
                    {r.trial ? 'free try' : `$${microsToDecimal(r.chargedMicros)}`}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
