import { microsToDecimal, SKILL_CATEGORIES, SKILL_CATEGORY_LABELS } from '@aetherpay/core';
import { buyerUse, withdrawableMicros } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { createSkill, importSkillFile, withdraw } from '@/actions/skills';
import { EMPTY_DRAFT, SimpleForm, SkillDraftForm } from '@/components/skill-forms';
import {
  Badge,
  Card,
  CardDescription,
  CardTitle,
  EmptyState,
  Input,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { priceText } from '@/lib/price';

export const metadata: Metadata = { title: 'Skills I sell' };

const DAY = 86_400_000;

export default async function SellerSkills({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const since = new Date(Date.now() - 30 * DAY);
  const [skills, earned30, earnedAll, withdrawable, payouts] = await Promise.all([
    prisma.skill.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      include: {
        liveVersion: { select: { number: true } },
      },
    }),
    prisma.creditEntry.aggregate({
      where: { projectId, kind: 'EARNING', createdAt: { gte: since } },
      _sum: { amountMicros: true },
    }),
    prisma.creditEntry.aggregate({
      where: { projectId, kind: 'EARNING' },
      _sum: { amountMicros: true },
    }),
    withdrawableMicros(prisma, projectId),
    prisma.creditEntry.findMany({
      where: { projectId, kind: 'PAYOUT' },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
  ]);
  const uses = new Map<string, number>();
  for (const u of await buyerUse(
    prisma,
    skills.map((s) => s.id),
  ))
    if (u.ok) uses.set(u.skillId, (uses.get(u.skillId) ?? 0) + u.uses);
  const categories = SKILL_CATEGORIES.map((id) => ({ id, label: SKILL_CATEGORY_LABELS[id] }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Skills I sell"
        description="List a skill, add test cases, and the platform checks it and shows buyers the score. You keep 85% of each paid use."
        actions={
          <Link href="/skills" className="text-sm underline">
            View the marketplace
          </Link>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardDescription>Earned, 30 days</CardDescription>
          <CardTitle className="font-mono">
            ${microsToDecimal(earned30._sum.amountMicros ?? 0n)}
          </CardTitle>
        </Card>
        <Card>
          <CardDescription>Earned, all time</CardDescription>
          <CardTitle className="font-mono">
            ${microsToDecimal(earnedAll._sum.amountMicros ?? 0n)}
          </CardTitle>
        </Card>
        <Card>
          <CardDescription>Can be withdrawn</CardDescription>
          <CardTitle className="font-mono">${microsToDecimal(withdrawable)}</CardTitle>
        </Card>
      </div>

      {skills.length === 0 ? (
        <EmptyState title="No skills yet">Create your first one below.</EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>Skill</Th>
                <Th>Status</Th>
                <Th>Price</Th>
                <Th>Uses by others, 30 days</Th>
              </tr>
            </thead>
            <tbody>
              {skills.map((s) => (
                <tr key={s.id}>
                  <Td>
                    <Link
                      className="font-medium underline"
                      href={`/projects/${projectId}/skills/${s.id}`}
                    >
                      {s.name}
                    </Link>
                    <p className="font-mono text-xs text-muted-foreground">{s.slug}</p>
                  </Td>
                  <Td>
                    {s.suspendedReason ? (
                      <Badge tone="critical">taken down</Badge>
                    ) : s.status === 'LIVE' ? (
                      <Badge tone="good">live v{s.liveVersion?.number ?? '?'}</Badge>
                    ) : s.liveVersionId ? (
                      <Badge tone="warning">unlisted</Badge>
                    ) : (
                      <Badge>draft</Badge>
                    )}
                  </Td>
                  <Td className="font-mono">{priceText(microsToDecimal(s.priceMicros))}</Td>
                  <Td>{uses.get(s.id) ?? 0}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      {canEdit(role) ? (
        <Card>
          <CardTitle>New skill</CardTitle>
          <CardDescription>
            Instructions skills are a procedure an AI follows (like a Claude Skill). Endpoint skills
            run on your own server, so your method stays private.
          </CardDescription>
          <div className="mt-4">
            <SkillDraftForm
              action={createSkill.bind(null, projectId)}
              categories={categories}
              initial={EMPTY_DRAFT}
              isNew
            />
          </div>
        </Card>
      ) : null}

      {canEdit(role) ? (
        <Card>
          <CardTitle>Import skills from a file</CardTitle>
          <CardDescription>
            A JSON file with up to 20 skills and their tests. Skills whose address is already used
            are skipped.
          </CardDescription>
          <div className="mt-4">
            <SimpleForm action={importSkillFile.bind(null, projectId)} submit="Import">
              <Input
                type="file"
                name="file"
                accept="application/json,.json"
                required
                aria-label="Skills file"
                className="w-full max-w-sm file:mr-3 file:border-0 file:bg-transparent file:text-foreground"
              />
              <label className="flex items-center gap-2 pb-2 text-sm">
                <input type="checkbox" name="publish" defaultChecked /> Publish right away
              </label>
            </SimpleForm>
          </div>
        </Card>
      ) : null}

      {role === 'OWNER' ? (
        <Card>
          <CardTitle>Withdraw earnings</CardTitle>
          <CardDescription>
            Sent in USDC on Base, from $10. Credit you topped up can be spent on skills but not
            withdrawn.
          </CardDescription>
          <div className="mt-4">
            <SimpleForm action={withdraw.bind(null, projectId)} submit="Request payout">
              <Input
                name="amountUsd"
                placeholder="Amount ($)"
                inputMode="decimal"
                className="w-32"
              />
              <Input name="address" placeholder="0x… address on Base" className="w-96 max-w-full" />
            </SimpleForm>
          </div>
          {payouts.length ? (
            <ul className="mt-4 space-y-1 text-sm">
              {payouts.map((p) => (
                <li key={p.id} className="font-mono text-xs">
                  {p.createdAt.toISOString().slice(0, 10)} · ${microsToDecimal(-p.amountMicros)} ·{' '}
                  {p.payoutStatus?.toLowerCase()}
                  {p.payoutTx ? ` · ${p.payoutTx.slice(0, 12)}…` : ''}
                  {p.note ? ` · ${p.note}` : ''}
                </li>
              ))}
            </ul>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
