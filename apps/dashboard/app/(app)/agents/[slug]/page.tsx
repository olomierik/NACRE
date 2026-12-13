import { BRAND, ERC8004_CHAINS } from '@aetherpay/core';
import type { TrackRecord } from '@aetherpay/db';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PublicPage, Stat } from '@/components/public-page';
import { API_URL, dollars, publicGet } from '@/lib/public-api';

export const revalidate = 60;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return { title: `Agent ${slug}` };
}

export default async function AgentProfile({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9-]{1,40}$/.test(slug)) notFound();
  const r = await publicGet<TrackRecord>(`/v1/public/agents/${slug}`, 60);
  if (!r) notFound();
  const chain = r.erc8004 ? ERC8004_CHAINS[r.erc8004.chainId] : undefined;
  return (
    <PublicPage
      label="Agent track record"
      title={r.name}
      intro={
        <>
          {r.description ? <p>{r.description}</p> : null}
          <p className="mt-1 text-sm">
            Public since {r.publicSince ? new Date(r.publicSince).toLocaleDateString('en-US') : '–'}{' '}
            · last activity{' '}
            {r.lastActivityAt ? new Date(r.lastActivityAt).toLocaleString('en-US') : 'none yet'}
          </p>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat
          label="Sealed vaults"
          value={String(r.vaults.sealed)}
          hint={`${String(r.vaults.active)} active now`}
        />
        <Stat
          label="Payments"
          value={String(r.payments.approved)}
          hint={`${dollars(r.payments.approvedMicros)} approved`}
        />
        <Stat
          label="Payments blocked"
          value={String(r.payments.blocked)}
          hint="Stopped by its policies and sealed limits"
        />
        <Stat
          label="Guarantee payouts"
          value={dollars(r.payouts.micros)}
          hint={`${String(r.payouts.count)} claimed from broken promises`}
        />
      </div>
      <div className="panel mt-4 p-6 text-sm">
        <p className="hud-label">On-chain identity</p>
        {r.erc8004 && chain ? (
          <p className="mt-2">
            ERC-8004 agent <span className="font-mono">#{r.erc8004.agentId}</span> on {chain.name} ·{' '}
            <a
              className="text-[var(--l-cyan)] hover:underline"
              href={`${chain.explorer}/tx/${r.erc8004.txHash}`}
              target="_blank"
              rel="noreferrer"
            >
              registration transaction ↗
            </a>
          </p>
        ) : (
          <p className="mt-2 text-[var(--l-dim)]">Not registered on chain yet.</p>
        )}
        <p className="mt-2 text-[var(--l-dim)]">
          Registration file:{' '}
          <a
            className="font-mono text-xs text-[var(--l-cyan)] hover:underline"
            href={`${API_URL}/v1/public/agents/${slug}/erc8004.json`}
          >
            {`${API_URL}/v1/public/agents/${slug}/erc8004.json`}
          </a>
        </p>
      </div>
      <p className="mt-6 text-xs text-[var(--l-dim)]">
        Figures come from {BRAND}&rsquo; append-only records of this agent&rsquo;s orders and
        payments. Past results do not predict future ones. Not investment advice.
      </p>
    </PublicPage>
  );
}
