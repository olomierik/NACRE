import { epochStart, parseGuaranteeTerms } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { deleteDraftGuarantee, linkGuarantee, walletCalls } from '@/actions/guarantees';
import {
  DepositStep,
  DisputeStep,
  MaintenanceStep,
  RegisterStep,
} from '@/components/guarantees/provider-forms';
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
import { bondedChain } from '@/lib/bonded';
import { prisma } from '@/lib/db';
import { timeAgo, usd } from '@/lib/format';
import { STATUS_TEXT, STATUS_TONE } from '@/lib/guarantee-status';

export const metadata: Metadata = { title: 'Guarantee' };

const EPOCH_TEXT = {
  COMPUTED: 'Waiting for monitors',
  CHALLENGE: 'Dispute window',
  DISPUTED: 'Disputed',
  FINALIZED: 'Final',
  VOIDED: 'Voided',
} as const;

const OUTCOME_TONE = {
  PENDING: 'warning',
  UPHELD: 'good',
  REJECTED: 'critical',
  EXPIRED: 'neutral',
} as const;

export default async function GuaranteeDetail({
  params,
}: {
  params: Promise<{ projectId: string; guaranteeId: string }>;
}) {
  const { projectId, guaranteeId } = await params;
  const { role } = await requireProject(projectId);
  const editable = canEdit(role);
  const g = await prisma.guarantee.findFirst({
    where: { id: guaranteeId, provider: { projectId } },
    include: {
      provider: true,
      epochResults: { orderBy: { epoch: 'desc' }, take: 48 },
      disputes: { orderBy: { createdAt: 'desc' }, take: 20 },
      maintenanceWindows: { where: { endsAt: { gte: new Date() } }, orderBy: { startsAt: 'asc' } },
    },
  });
  if (!g) notFound();
  const t = parseGuaranteeTerms(g.terms);
  const chain = bondedChain();
  const now = Date.now();
  const disputable = g.epochResults
    .filter(
      (r) => r.state === 'CHALLENGE' && r.challengeEndsAt && r.challengeEndsAt.getTime() > now,
    )
    .map((r) => r.epoch);
  const plan = walletCalls.bind(null, projectId, g.id);
  const minBond = BigInt(Math.round(Number(t.minBondUsd) * 1e6));

  return (
    <div className="space-y-6">
      <PageHeader
        title={g.name}
        description={`${g.method} ${g.endpointUrl}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={STATUS_TONE[g.status]}>{STATUS_TEXT[g.status]}</Badge>
            {g.onchainId !== null ? (
              <Link href={`/guarantees/${g.id}`} className="text-sm underline">
                Public page
              </Link>
            ) : null}
          </div>
        }
      />

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardDescription>Bond</CardDescription>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{usd(g.bondMicros)}</p>
          <p className="text-xs text-muted-foreground">Minimum {usd(minBond)} for the badge</p>
        </Card>
        <Card>
          <CardDescription>Promise</CardDescription>
          <p className="mt-1 text-sm">
            {(t.uptimeTargetBps / 100).toString()}% uptime · p95 ≤ {t.p95LatencyMs} ms · errors ≤{' '}
            {(t.maxErrorRateBps / 100).toString()}% · invalid format ≤{' '}
            {(t.maxSchemaFailBps / 100).toString()}%
          </p>
        </Card>
        <Card>
          <CardDescription>Payout rule</CardDescription>
          <p className="mt-1 text-sm">
            {t.payoutMultiple}× spend in broken minutes, at most ${t.epochCapUsd} per{' '}
            {t.epochSeconds / 3600}-hour epoch, no buyer above 20% of it.
          </p>
        </Card>
      </div>

      {editable && g.onchainId === null ? (
        <Card>
          <CardTitle>1. Register on chain</CardTitle>
          <CardDescription>
            Send GuaranteeRegistry.register from the bond owner wallet{' '}
            <span className="font-mono">{g.provider.ownerAddress}</span>. The terms are checked
            against this draft before it is linked. Receipts are signed by{' '}
            <span className="font-mono">{g.signerAddress}</span>.
          </CardDescription>
          <div className="mt-4">
            {chain ? (
              <RegisterStep plan={plan} link={linkGuarantee.bind(null, projectId, g.id)} />
            ) : (
              <p className="text-sm text-muted-foreground">
                The guarantee contracts are not configured on this dashboard.
              </p>
            )}
          </div>
          <form action={deleteDraftGuarantee.bind(null, projectId, g.id)} className="mt-4">
            <Button type="submit" variant="ghost" size="sm">
              Delete draft
            </Button>
          </form>
        </Card>
      ) : null}

      {editable && g.onchainId !== null ? (
        <>
          <Card>
            <CardTitle>Bond</CardTitle>
            <CardDescription>
              On-chain guarantee #{g.onchainId.toString()}. The bonded badge shows while the bond is
              at or above the minimum.
            </CardDescription>
            <div className="mt-4">
              <DepositStep plan={plan} />
            </div>
          </Card>

          <Card>
            <CardTitle>Add receipts to your API</CardTitle>
            <CardDescription>
              Paid calls only count when receipts arrive. The seller SDK signs one per paid call and
              serves the health endpoint monitors check every minute.
            </CardDescription>
            <pre className="mt-3 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed">
              {`npm i @bonded/x402-seller

import { createBondedSeller } from '@bonded/x402-seller';
import { bondedHono } from '@bonded/x402-seller/hono';

const seller = createBondedSeller({
  guaranteeId: ${g.onchainId.toString()}n,
  signer: process.env.BONDED_SIGNER_KEY, // key of ${g.signerAddress}
  registry: '${chain?.deployment.registry ?? '0x…'}',
  chainId: ${String(chain?.deployment.chainId ?? 84532)},
});
app.use('*', bondedHono(seller)); // after your x402 payment middleware`}
            </pre>
          </Card>

          <Card>
            <CardTitle>Planned maintenance</CardTitle>
            <CardDescription>
              {g.maintenanceWindows.length === 0
                ? 'None announced.'
                : g.maintenanceWindows
                    .map(
                      (w) =>
                        `${w.startsAt.toISOString().slice(0, 16).replace('T', ' ')} – ${w.endsAt.toISOString().slice(11, 16)} UTC`,
                    )
                    .join(' · ')}
            </CardDescription>
            <div className="mt-4">
              <MaintenanceStep plan={plan} />
            </div>
          </Card>

          <Card>
            <CardTitle>Dispute an epoch</CardTitle>
            <CardDescription>
              If the monitors got it wrong, dispute within 24 hours of the result. $25 USDC fee.
            </CardDescription>
            <div className="mt-4">
              <DisputeStep plan={plan} epochs={disputable} />
            </div>
          </Card>
        </>
      ) : null}

      <Card className="p-0">
        <div className="p-5 pb-0">
          <CardTitle>Recent epochs</CardTitle>
        </div>
        {g.epochResults.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">No epochs settled yet.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Start (UTC)</Th>
                <Th>Down</Th>
                <Th>p95</Th>
                <Th>Covered</Th>
                <Th>Paid out</Th>
                <Th>State</Th>
              </tr>
            </thead>
            <tbody>
              {g.epochResults.map((r) => (
                <tr key={r.epoch}>
                  <Td className="font-mono text-xs">
                    {epochStart(r.epoch, t.epochSeconds)
                      .toISOString()
                      .slice(0, 16)
                      .replace('T', ' ')}
                  </Td>
                  <Td className="tabular-nums">
                    {r.downMinutes}/{r.minutesObserved} min
                  </Td>
                  <Td className="tabular-nums">{r.p95LatencyMs ?? '–'} ms</Td>
                  <Td className="tabular-nums">{usd(r.coveredMicros)}</Td>
                  <Td className="tabular-nums">
                    {r.breached ? (
                      <span className="text-critical">
                        {usd(r.totalPayoutMicros)} ({r.breaches.join(', ')})
                      </span>
                    ) : (
                      '–'
                    )}
                  </Td>
                  <Td className="text-xs">{EPOCH_TEXT[r.state]}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {g.disputes.length > 0 ? (
        <Card className="p-0">
          <div className="p-5 pb-0">
            <CardTitle>Disputes</CardTitle>
          </div>
          <Table>
            <thead>
              <tr>
                <Th>Epoch</Th>
                <Th>Reason</Th>
                <Th>Opened</Th>
                <Th>Outcome</Th>
              </tr>
            </thead>
            <tbody>
              {g.disputes.map((d) => (
                <tr key={d.id}>
                  <Td className="font-mono text-xs">{d.epoch}</Td>
                  <Td className="max-w-md truncate text-sm">{d.reason}</Td>
                  <Td className="text-xs">{timeAgo(d.createdAt)}</Td>
                  <Td>
                    <Badge tone={OUTCOME_TONE[d.outcome]}>{d.outcome.toLowerCase()}</Badge>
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
