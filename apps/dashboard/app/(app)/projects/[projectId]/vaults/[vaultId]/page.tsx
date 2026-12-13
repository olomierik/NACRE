import { parseSpendVaultRules, replaySpend, vaultPhase } from '@aetherpay/core';
import { getUsage } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { deleteDraftVault, sealVault, updateVaultRules } from '@/actions/vaults';
import { Badge, Button, Card, CardDescription, CardTitle, PageHeader } from '@/components/ui';
import { RulesForm, SealForm } from '@/components/vault-forms';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo, usd } from '@/lib/format';
import { describeSpendRules } from '@/lib/vaults';

export const metadata: Metadata = { title: 'Vault' };
export const dynamic = 'force-dynamic';

const PHASE_TONE = { draft: 'neutral', sealed: 'good', ended: 'info' } as const;

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`text-lg font-semibold tabular-nums ${tone === 'good' ? 'text-good' : tone === 'bad' ? 'text-critical' : ''}`}
      >
        {value}
      </p>
    </div>
  );
}

export default async function VaultPage({
  params,
}: {
  params: Promise<{ projectId: string; vaultId: string }>;
}) {
  const { projectId, vaultId } = await params;
  const { role } = await requireProject(projectId);
  const vault = await prisma.vault.findFirst({
    where: { id: vaultId, projectId },
    include: { agent: { select: { id: true, name: true } } },
  });
  if (!vault) notFound();
  const now = new Date();
  const phase = vaultPhase(vault, now);
  const editable = canEdit(role) && phase !== 'ended';
  const events = await prisma.vaultEvent.findMany({
    where: { vaultId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const base = `/projects/${projectId}/vaults`;
  const spendRules = parseSpendVaultRules(vault.rules);
  const lines = describeSpendRules(spendRules);

  return (
    <div className="space-y-6">
      <PageHeader
        title={vault.name}
        description={`Spending vault for ${vault.agent.name}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={PHASE_TONE[phase]}>{phase}</Badge>
            <Link href={base} className="text-sm text-muted-foreground hover:underline">
              All vaults
            </Link>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Rules</CardTitle>
          <CardDescription>
            {phase === 'draft'
              ? 'Draft: not enforced yet.'
              : phase === 'sealed'
                ? `Locked until ${vault.sealedUntil?.toUTCString() ?? ''}. They can only get stricter.`
                : `Session ended ${vault.sealedUntil?.toUTCString() ?? ''}.`}
          </CardDescription>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </Card>
        {phase === 'draft' && canEdit(role) ? (
          <Card>
            <CardTitle>Seal</CardTitle>
            <CardDescription>
              Once sealed, the rules are enforced on every request and can only be tightened until
              the time runs out. There is no early unlock.
            </CardDescription>
            <div className="mt-4">
              <SealForm action={sealVault.bind(null, projectId, vault.id)} />
            </div>
            <form action={deleteDraftVault.bind(null, projectId, vault.id)} className="mt-4">
              <Button size="sm" variant="outline">
                Delete draft
              </Button>
            </form>
          </Card>
        ) : (
          <ConnectCard />
        )}
      </div>

      <SpendSection projectId={projectId} vault={vault} rules={spendRules} phase={phase} />

      {editable ? (
        <Card>
          <CardTitle>{phase === 'sealed' ? 'Tighten' : 'Edit rules'}</CardTitle>
          <div className="mt-4">
            <RulesForm
              action={updateVaultRules.bind(null, projectId, vault.id)}
              spend={spendRules}
              sealed={phase === 'sealed'}
            />
          </div>
        </Card>
      ) : null}

      <Card>
        <CardTitle>History</CardTitle>
        <ul className="mt-3 space-y-1 text-sm">
          {events.map((e) => (
            <li key={e.id} className="flex gap-3">
              <span className="w-24 shrink-0 text-muted-foreground">
                {timeAgo(e.createdAt, now)}
              </span>
              <span className="font-medium">{e.type.toLowerCase().replace('_', ' ')}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ConnectCard() {
  return (
    <Card>
      <CardTitle>Connect the agent</CardTitle>
      <CardDescription>
        Nothing to change: every payment the agent authorizes with its agent key now passes through
        this vault.
      </CardDescription>
      <p className="mt-3 text-xs text-muted-foreground">
        Using Claude Code, Cursor or Codex? Add the remote MCP server with the agent key:
      </p>
      <pre className="mt-2 overflow-x-auto rounded bg-muted p-3 font-mono text-xs">
        {`claude mcp add --transport http privex https://api.privex.world/mcp \
  --header "Authorization: Bearer ap_ak_…"`}
      </pre>
    </Card>
  );
}

async function SpendSection({
  projectId,
  vault,
  rules,
  phase,
}: {
  projectId: string;
  vault: { id: string; agentId: string; sealedAt: Date | null };
  rules: ReturnType<typeof parseSpendVaultRules>;
  phase: 'draft' | 'sealed' | 'ended';
}) {
  const pending = await prisma.paymentApproval.count({
    where: { vaultId: vault.id, status: 'PENDING', expiresAt: { gt: new Date() } },
  });
  if (phase !== 'draft' && vault.sealedAt) {
    const usage = await getUsage(prisma, {
      projectId,
      agentId: vault.agentId,
      since: vault.sealedAt,
    });
    return (
      <Card>
        <CardTitle>Spending since the seal</CardTitle>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Total" value={usd(usage.spentMicros.total ?? 0n)} />
          <Stat label="Last 24 h" value={usd(usage.spentMicros.daily ?? 0n)} />
          <Stat label="Last hour" value={usd(usage.spentMicros.hourly ?? 0n)} />
          <Stat label="Waiting for approval" value={String(pending)} />
        </div>
        {pending > 0 ? (
          <Link
            href={`/projects/${projectId}/approvals`}
            className="mt-3 inline-block text-sm text-primary hover:underline"
          >
            Review approvals
          </Link>
        ) : null}
      </Card>
    );
  }

  // Draft: replay the agent's last 30 days against these rules.
  const since = new Date(Date.now() - 30 * 86_400_000);
  const past = await prisma.payment.findMany({
    where: {
      projectId,
      agentId: vault.agentId,
      direction: 'OUTBOUND',
      status: { in: ['AUTHORIZED', 'SETTLED'] },
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'asc' },
    take: 5_000,
    select: {
      createdAt: true,
      url: true,
      network: true,
      asset: true,
      payTo: true,
      amountMicros: true,
    },
  });
  const r = replaySpend(
    rules,
    past.map((p) => ({
      at: p.createdAt,
      url: p.url,
      network: p.network,
      asset: p.asset,
      payTo: p.payTo,
      amountMicros: p.amountMicros ?? undefined,
    })),
  );
  return (
    <Card>
      <CardTitle>Replay: the last 30 days under these rules</CardTitle>
      <CardDescription>
        The agent&apos;s real payments, run through this draft as if it had been sealed. Tune the
        rules until the result looks right, then seal.
      </CardDescription>
      {r.total === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No payments in the last 30 days to replay.
        </p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Payments" value={String(r.total)} />
            <Stat
              label="Would go through"
              value={`${String(r.allowed)} (${usd(r.allowedMicros)})`}
            />
            <Stat label="Would need approval" value={String(r.needingApproval)} />
            <Stat
              label="Would be blocked"
              value={`${String(r.denied)} (${usd(r.deniedMicros)})`}
              {...(r.denied > 0 ? { tone: 'bad' as const } : {})}
            />
          </div>
          {r.examples.length > 0 ? (
            <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
              {r.examples.map((e) => (
                <li key={`${e.at.toISOString()}-${e.url}`}>
                  {e.at.toISOString().slice(0, 16).replace('T', ' ')} · {e.code} · {e.url}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </Card>
  );
}
