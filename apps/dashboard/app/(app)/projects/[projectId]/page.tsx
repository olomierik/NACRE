import type { Metadata } from 'next';
import Link from 'next/link';
import { BarList, StatTile } from '@/components/bar-list';
import { Card, CardDescription, CardTitle, PageHeader } from '@/components/ui';
import { VolumeChart } from '@/components/volume-chart';
import { requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { usd } from '@/lib/format';
import { dailyVolume, denyReasons, topHosts, totals } from '@/lib/queries';

export const metadata: Metadata = { title: 'Overview' };

const toUsd = (m: bigint) => Number(m) / 1_000_000;

export default async function Overview({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await requireProject(projectId);
  const [t, volume, hosts, denials, anyPayment] = await Promise.all([
    totals(projectId),
    dailyVolume(projectId),
    topHosts(projectId),
    denyReasons(projectId),
    prisma.payment.findFirst({ where: { projectId }, select: { id: true } }),
  ]);
  const attempts = t.settled + t.denied + t.failed;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description="Last 30 days, settled payments only unless noted."
      />

      {anyPayment ? null : (
        <Card className="border-primary/40">
          <CardTitle>Get started</CardTitle>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>
              Use skills:{' '}
              <Link className="underline" href={`/projects/${projectId}/connect`}>
                connect Claude
              </Link>{' '}
              with one link, or{' '}
              <Link className="underline" href="/skills">
                try one here
              </Link>
              .
            </li>
            <li>
              Sell a skill:{' '}
              <Link className="underline" href={`/projects/${projectId}/skills`}>
                write it, add tests and publish
              </Link>
              . You keep 85% of each paid run.
            </li>
            <li>
              Give an AI agent a budget: create an{' '}
              <Link className="underline" href={`/projects/${projectId}/agents`}>
                agent
              </Link>{' '}
              and an{' '}
              <Link className="underline" href={`/projects/${projectId}/keys`}>
                agent key
              </Link>
              , then pass it to <code>createAgent({'{ apiKey }'})</code>.
            </li>
            <li>
              Charge for your own API: create a server key and add the middleware. Payments appear
              here as they happen.
            </li>
          </ul>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Spent by agents" value={usd(t.spentMicros)} />
        <StatTile label="Earned by endpoints" value={usd(t.earnedMicros)} />
        <StatTile
          label="Payment attempts"
          value={attempts.toLocaleString('en-US')}
          hint={`${t.settled.toLocaleString('en-US')} settled · ${t.denied.toLocaleString('en-US')} denied · ${t.failed.toLocaleString('en-US')} failed`}
        />
        <StatTile label="Active agents" value={t.activeAgents.toLocaleString('en-US')} />
      </div>

      <Card>
        <CardTitle>Daily volume</CardTitle>
        <CardDescription>USD settled per day (UTC)</CardDescription>
        <div className="mt-4">
          <VolumeChart
            data={volume.map((d) => ({
              day: d.day,
              out: toUsd(d.outMicros),
              in: toUsd(d.inMicros),
            }))}
          />
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Top paid services</CardTitle>
          <CardDescription>Where your agents spend, by USD settled</CardDescription>
          <div className="mt-4">
            <BarList
              empty="No agent spending yet"
              items={hosts.map((h) => ({
                label: h.label,
                value: toUsd(h.micros),
                display: usd(h.micros),
                detail: `${String(h.count)} payments`,
              }))}
            />
          </div>
        </Card>
        <Card>
          <CardTitle>Why payments were denied</CardTitle>
          <CardDescription>Policy denials by reason (all attempts)</CardDescription>
          <div className="mt-4">
            <BarList
              empty="No denials"
              tone="count"
              items={denials.map((d) => ({
                label: d.label.replaceAll('_', ' ').toLowerCase(),
                value: d.count,
                display: d.count.toLocaleString('en-US'),
              }))}
            />
          </div>
        </Card>
      </div>
    </div>
  );
}
