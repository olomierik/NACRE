import { BRAND } from '@aetherpay/core';
import type { PlatformStats } from '@aetherpay/db';
import type { Metadata } from 'next';
import { PublicPage, Stat } from '@/components/public-page';
import { dollars, publicGet } from '@/lib/public-api';

export const metadata: Metadata = { title: 'Stats' };
export const revalidate = 300;

export default async function Stats() {
  const s = await publicGet<PlatformStats>('/v1/public/stats', 300);
  if (!s) {
    return (
      <PublicPage label="Stats" title="Usage, in the open">
        <p className="panel p-6 text-sm text-[var(--l-dim)]">
          The API did not answer just now. Refresh in a moment.
        </p>
      </PublicPage>
    );
  }
  const d = s.last30d;
  return (
    <PublicPage
      label="Stats"
      title="Usage, in the open"
      intro={
        <>
          Counted from {BRAND}&rsquo; append-only records, refreshed every 5 minutes. No account
          details, only totals.
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Weekly active agents"
          value={String(s.weeklyActiveAgents)}
          hint="Paid for something in the last 7 days"
        />
        <Stat
          label="Payments approved (30 d)"
          value={String(d.paymentsApproved)}
          hint={dollars(d.paymentsApprovedMicros)}
        />
        <Stat
          label="Payments blocked (30 d)"
          value={String(d.paymentsBlocked)}
          hint={`${dollars(d.paymentsBlockedMicros)} kept from leaving`}
        />
        <Stat
          label="30-day retention"
          value={s.retention30d === null ? '–' : `${String(Math.round(s.retention30d * 100))}%`}
          hint="Projects 30–60 days old still active"
        />
        <Stat
          label="Bonded APIs"
          value={String(s.totals.bondedGuarantees)}
          hint={`${dollars(s.totals.bondedMicros, 0)} USDC bonded on Base`}
        />
        <Stat
          label="Epochs settled (30 d)"
          value={String(d.epochsSettled)}
          hint={`${String(d.epochsBreached)} broke a promise · ${dollars(d.payoutsMicros)} paid to buyers`}
        />
        <Stat
          label="Sealed vaults"
          value={String(s.totals.sealedVaults)}
          hint={`${String(s.totals.projects)} projects`}
        />
        <Stat
          label="Agents"
          value={String(s.totals.agents)}
          hint={`${String(s.totals.publicAgents)} with a public record`}
        />
      </div>
      <p className="mt-6 text-xs text-[var(--l-dim)]">
        Generated {new Date(s.generatedAt).toLocaleString('en-US', { timeZone: 'UTC' })} UTC.
      </p>
    </PublicPage>
  );
}
