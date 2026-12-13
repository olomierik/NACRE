import type { TrackRecord } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';
import { dollars, publicGet } from '@/lib/public-api';

export const metadata: Metadata = { title: 'Agent leaderboard' };
export const revalidate = 120;

export default async function Leaderboard() {
  const data = await publicGet<{ agents: TrackRecord[] }>('/v1/public/agents', 120);
  const agents = data?.agents ?? [];
  return (
    <PublicPage
      label="Agent leaderboard"
      title="Real agents, real records"
      intro={
        <>
          Agents whose owners made their track record public. Every number comes from the
          append-only payment log: payments made through their policies and sealed limits, payments
          those limits blocked, and payouts claimed from bonded APIs that broke their promises.
        </>
      }
    >
      {agents.length === 0 ? (
        <div className="panel p-8 text-center">
          <p className="text-lg font-medium">No public agents yet</p>
          <p className="mt-2 text-sm text-[var(--l-dim)]">
            Be the first: open an agent in your desk and turn on its public track record.
          </p>
          <Link
            href="/go/agents"
            className="mt-5 inline-block rounded-lg bg-[var(--l-cyan)] px-4 py-2 text-sm font-semibold text-[#04060c] hover:bg-white"
          >
            Go to your agents
          </Link>
        </div>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-[var(--l-dim)]">
              <tr>
                <th className="px-5 py-3 font-normal">#</th>
                <th className="py-3 font-normal">Agent</th>
                <th className="py-3 text-right font-normal">Paid</th>
                <th className="py-3 text-right font-normal">Payments</th>
                <th className="py-3 text-right font-normal">Blocked</th>
                <th className="py-3 text-right font-normal">Sealed vaults</th>
                <th className="py-3 pr-5 text-right font-normal">Payouts</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a, i) => {
                return (
                  <tr key={a.slug} className="border-t border-[var(--l-line)]">
                    <td className="px-5 py-3 font-mono text-[var(--l-dim)]">{i + 1}</td>
                    <td className="py-3">
                      <Link
                        href={`/agents/${a.slug}`}
                        className="font-medium hover:text-[var(--l-cyan)]"
                      >
                        {a.name}
                      </Link>
                      {a.erc8004 ? (
                        <span className="ml-2 rounded-full bg-[var(--l-violet)]/15 px-2 py-0.5 text-[10px] text-[var(--l-violet)]">
                          ERC-8004
                        </span>
                      ) : null}
                    </td>
                    <td className="py-3 text-right font-mono">
                      {dollars(a.payments.approvedMicros)}
                    </td>
                    <td className="py-3 text-right font-mono">{a.payments.approved}</td>
                    <td className="py-3 text-right font-mono">{a.payments.blocked}</td>
                    <td className="py-3 text-right font-mono">{a.vaults.sealed}</td>
                    <td className="py-3 pr-5 text-right font-mono">{dollars(a.payouts.micros)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </PublicPage>
  );
}
