import { microsToDecimal } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { adminAddTest, adminSettlePayout, adminSuspend } from '@/actions/skills';
import { SimpleForm } from '@/components/skill-forms';
import {
  Badge,
  Card,
  CardDescription,
  CardTitle,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
  Th,
} from '@/components/ui';
import { requireUser } from '@/lib/access';
import { prisma } from '@/lib/db';
import { isPlatformAdmin } from '@/lib/skills';

export const metadata: Metadata = { title: 'Skills admin' };
export const dynamic = 'force-dynamic';

export default async function SkillsAdmin() {
  const user = await requireUser();
  if (!(await isPlatformAdmin(user.id, user.email))) notFound();
  const [skills, payouts, fees] = await Promise.all([
    prisma.skill.findMany({
      where: { liveVersionId: { not: null } },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: {
        project: { select: { name: true } },
        _count: { select: { tests: { where: { source: 'PLATFORM' } } } },
        checkRuns: { where: { versionId: { not: null } }, orderBy: { startedAt: 'desc' }, take: 1 },
      },
    }),
    prisma.creditEntry.findMany({
      where: { kind: 'PAYOUT', payoutStatus: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      include: { project: { select: { name: true } } },
    }),
    prisma.creditEntry.aggregate({ where: { kind: 'FEE' }, _sum: { amountMicros: true } }),
  ]);

  return (
    <div className="app-dark min-h-screen">
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
        <PageHeader
          title="Skills admin"
          description={`Platform fees so far: $${microsToDecimal(fees._sum.amountMicros ?? 0n)}`}
        />

        <Card className="p-0">
          <div className="p-5 pb-2">
            <CardTitle>Payouts waiting ({payouts.length})</CardTitle>
            <CardDescription>Send the USDC on Base, then paste the transaction.</CardDescription>
          </div>
          <Table>
            <thead>
              <tr>
                <Th>Project</Th>
                <Th>Amount</Th>
                <Th>To</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {payouts.map((p) => (
                <tr key={p.id}>
                  <Td>{p.project?.name}</Td>
                  <Td className="font-mono">${microsToDecimal(-p.amountMicros)}</Td>
                  <Td className="font-mono text-xs">{p.payoutAddress}</Td>
                  <Td>
                    <SimpleForm action={adminSettlePayout} submit="Save">
                      <input type="hidden" name="id" value={p.id} />
                      <Select name="status" defaultValue="PAID" aria-label="Status">
                        <option value="PAID">Paid</option>
                        <option value="REJECTED">Rejected</option>
                      </Select>
                      <Input name="payoutTx" placeholder="0x… tx" className="w-44" />
                      <Input name="note" placeholder="Note" className="w-32" />
                    </SimpleForm>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card>
          <CardTitle>Add a hidden platform test</CardTitle>
          <CardDescription>
            Graded on every check; sellers never see it, so they cannot tune for it.
          </CardDescription>
          <div className="mt-4">
            <SimpleForm action={adminAddTest} submit="Add test">
              <Input name="slug" placeholder="skill address" className="w-48" />
              <Input name="name" placeholder="Test name" className="w-48" />
              <Textarea name="input" placeholder="Input" rows={2} className="w-80" />
              <Textarea name="mustContain" placeholder="Must contain (one per line)" rows={2} />
              <Textarea name="mustNotContain" placeholder="Must not contain" rows={2} />
              <Input name="maxSeconds" placeholder="Max seconds" className="w-28" />
            </SimpleForm>
          </div>
        </Card>

        <Card className="p-0">
          <div className="p-5 pb-2">
            <CardTitle>Listed skills</CardTitle>
            <CardDescription>
              Give a reason to take a skill down; leave it empty to clear a takedown.
            </CardDescription>
          </div>
          <Table>
            <thead>
              <tr>
                <Th>Skill</Th>
                <Th>Seller</Th>
                <Th>Last check</Th>
                <Th>Takedown</Th>
              </tr>
            </thead>
            <tbody>
              {skills.map((s) => {
                const c = s.checkRuns[0];
                return (
                  <tr key={s.id}>
                    <Td>
                      <Link className="underline" href={`/skills/${s.slug}`}>
                        {s.name}
                      </Link>{' '}
                      {s.suspendedReason ? <Badge tone="critical">down</Badge> : null}
                      <p className="text-xs text-muted-foreground">
                        {s._count.tests} platform tests
                      </p>
                    </Td>
                    <Td>{s.project.name}</Td>
                    <Td className="text-xs">
                      {c ? (c.error ?? `${String(c.passed)}/${String(c.total)}`) : '–'}
                    </Td>
                    <Td>
                      <SimpleForm action={adminSuspend} submit="Apply">
                        <input type="hidden" name="slug" value={s.slug} />
                        <Input
                          name="reason"
                          defaultValue={s.suspendedReason ?? ''}
                          placeholder="Reason"
                          className="w-48"
                        />
                      </SimpleForm>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      </main>
    </div>
  );
}
