import { explorerTxUrl, getChain, PLAN_FEATURES, PRO_MONTHLY_MICROS } from '@aetherpay/core';
import type { Metadata } from 'next';
import { confirmPlanPayment } from '@/actions/desk';
import { PlanPayment, type PayChain } from '@/components/desk-forms';
import {
  Badge,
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
import { projectPlan, treasuryAddress } from '@/lib/plan';

export const metadata: Metadata = { title: 'Plan' };

/** Networks Pro can be paid on (the same as PLAN_PAYMENT_CHAINS in @aetherpay/db). */
function payChains(): PayChain[] {
  return [8453, 42161].flatMap((id) => {
    const c = getChain(`eip155:${String(id)}`);
    return c ? [{ chainId: id, name: c.name, usdc: c.usdc.address }] : [];
  });
}

export default async function Plan({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const [plan, payments] = await Promise.all([
    projectPlan(projectId),
    prisma.planPayment.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ]);
  const treasury = treasuryAddress();
  const chains = payChains();
  const pro = plan.plan === 'PRO';

  return (
    <div className="space-y-6">
      <PageHeader title="Plan" description="Free to start. Pro is paid in USDC from your wallet." />
      <Card>
        <div className="flex items-center gap-3">
          <CardTitle>{pro ? 'Pro' : 'Free'}</CardTitle>
          <Badge tone={pro ? 'good' : 'neutral'}>{pro ? 'active' : 'current plan'}</Badge>
        </div>
        <CardDescription>
          {pro && plan.until
            ? `Paid until ${plan.until.toUTCString().slice(5, 16)}. Paying again adds months on top.`
            : 'Upgrade when your agents need more room.'}
        </CardDescription>
        <ul className="mt-4 grid gap-1 text-sm sm:grid-cols-2">
          {PLAN_FEATURES[plan.plan].map((f) => (
            <li key={f}>· {f}</li>
          ))}
        </ul>
      </Card>

      {canEdit(role) ? (
        <Card>
          <CardTitle>{pro ? 'Extend Pro' : 'Upgrade to Pro'}</CardTitle>
          <CardDescription>
            ${(Number(PRO_MONTHLY_MICROS) / 1e6).toFixed(0)} a month. Pro includes:{' '}
            {PLAN_FEATURES.PRO.join(' · ')}
          </CardDescription>
          <div className="mt-4">
            {treasury ? (
              <PlanPayment
                action={confirmPlanPayment.bind(null, projectId)}
                chains={chains}
                treasury={treasury}
                monthlyMicros={PRO_MONTHLY_MICROS.toString()}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Payments open soon. Until then every project can use the Free plan.
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {payments.length ? (
        <Card className="p-0">
          <div className="p-5 pb-2">
            <CardTitle>Payments</CardTitle>
          </div>
          <Table>
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Amount</Th>
                <Th>Months</Th>
                <Th>Transaction</Th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => {
                return (
                  <tr key={p.id}>
                    <Td>{p.createdAt.toUTCString().slice(5, 16)}</Td>
                    <Td className="font-mono">${(Number(p.amountMicros) / 1e6).toFixed(2)}</Td>
                    <Td>{p.months}</Td>
                    <Td>
                      <a
                        className="font-mono text-xs underline"
                        href={explorerTxUrl(`eip155:${String(p.chainId)}`, p.txHash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {p.txHash.slice(0, 10)}…
                      </a>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
