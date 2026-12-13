import type { EpochView } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BondBadge } from '@/components/guarantees/guarantee-card';
import { PublicPage, Stat } from '@/components/public-page';
import { RANGES, reliabilityReport, usdText, type Range } from '@/lib/guarantees';

export const revalidate = 60;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const r = await reliabilityReport(id, '30d');
  return { title: r ? `${r.guarantee.name}: reliability` : 'Reliability' };
}

interface Day {
  day: string;
  observed: number;
  down: number;
  breached: number;
  payoutUsd: number;
}

/** Epochs grouped by UTC day, oldest first, for the uptime strip. */
function byDay(epochs: readonly EpochView[]): Day[] {
  const days = new Map<string, Day>();
  for (const e of epochs) {
    const day = e.start.slice(0, 10);
    const d = days.get(day) ?? { day, observed: 0, down: 0, breached: 0, payoutUsd: 0 };
    d.observed += e.minutesObserved;
    d.down += e.downMinutes;
    if (e.breached) d.breached += 1;
    d.payoutUsd += Number(e.payoutUsd);
    days.set(day, d);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

function dayTone(d: Day): string {
  if (d.observed === 0) return 'bg-[var(--l-line)]';
  if (d.breached > 0) return 'bg-[var(--l-red)]';
  if (d.down > 0) return 'bg-[var(--l-amber)]';
  return 'bg-[var(--l-green)]';
}

const STATE_TEXT: Record<EpochView['state'], string> = {
  COMPUTED: 'Waiting for monitors',
  CHALLENGE: 'Dispute window',
  DISPUTED: 'Disputed',
  FINALIZED: 'Final',
  VOIDED: 'Voided',
};

export default async function Reliability({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ range?: string }>;
}) {
  const { id } = await params;
  const { range: raw } = await searchParams;
  const range: Range = RANGES.find((r) => r === raw) ?? '30d';
  const report = await reliabilityReport(id, range);
  if (!report) notFound();
  const { guarantee: g, summary: s, epochs } = report;
  const days = byDay(epochs);
  const notable = epochs.filter((e) => e.breached || e.downMinutes > 0).slice(0, 50);

  return (
    <PublicPage
      label="Reliability"
      title={g.name}
      intro={
        <span className="flex flex-wrap items-center gap-2">
          <BondBadge g={g} />
          <span>
            {g.provider.name} ·{' '}
            <span className="font-mono text-xs">
              {g.method} {g.endpointUrl}
            </span>
          </span>
        </span>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Bond"
          value={usdText(g.bondUsd, 0)}
          hint={`Floor ${usdText(g.minBondUsd, 0)} USDC`}
        />
        <Stat
          label={`Uptime (${range})`}
          value={s?.uptimePct ? `${s.uptimePct}%` : '–'}
          hint={`Promised ${g.terms.uptimePct}%`}
        />
        <Stat
          label={`p95 response (${range})`}
          value={s?.p95LatencyMs != null ? `${String(s.p95LatencyMs)} ms` : '–'}
          hint={`Promised ≤ ${String(g.terms.p95LatencyMs)} ms`}
        />
        <Stat
          label={`Paid to buyers (${range})`}
          value={usdText(s?.paidOutUsd ?? '0')}
          hint={`${String(s?.breachedEpochs ?? 0)} of ${String(s?.epochs ?? 0)} epochs broke a promise`}
        />
      </div>

      <section className="panel mt-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-medium">Daily record</h2>
          <nav className="flex gap-1 text-xs">
            {RANGES.map((r) => (
              <Link
                key={r}
                href={`/guarantees/${g.id}?range=${r}`}
                className={`rounded-md px-2 py-1 ${r === range ? 'bg-[var(--l-cyan)] text-[#04060c]' : 'text-[var(--l-dim)] hover:text-[var(--l-text)]'}`}
              >
                {r}
              </Link>
            ))}
          </nav>
        </div>
        {days.length === 0 ? (
          <p className="mt-4 text-sm text-[var(--l-dim)]">No settled epochs in this range yet.</p>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap gap-1" role="list">
              {days.map((d) => (
                <span
                  key={d.day}
                  role="listitem"
                  title={`${d.day}: ${String(d.down)} down minutes of ${String(d.observed)}${d.breached ? `, ${String(d.breached)} breached epochs, $${d.payoutUsd.toFixed(2)} paid` : ''}`}
                  className={`h-8 w-2.5 rounded-sm ${dayTone(d)}`}
                />
              ))}
            </div>
            <p className="mt-3 flex flex-wrap gap-4 text-xs text-[var(--l-dim)]">
              <span>
                <span className="mr-1 inline-block size-2 rounded-sm bg-[var(--l-green)]" />
                All up
              </span>
              <span>
                <span className="mr-1 inline-block size-2 rounded-sm bg-[var(--l-amber)]" />
                Some down minutes, within the promise
              </span>
              <span>
                <span className="mr-1 inline-block size-2 rounded-sm bg-[var(--l-red)]" />
                Promise broken, buyers paid
              </span>
            </p>
          </>
        )}
      </section>

      <section className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="panel p-5 text-sm">
          <h2 className="font-medium">The promise</h2>
          <dl className="mt-3 space-y-2">
            {(
              [
                ['Uptime', `${g.terms.uptimePct}% a month`],
                ['p95 response', `≤ ${String(g.terms.p95LatencyMs)} ms`],
                ['Errors', `≤ ${g.terms.maxErrorRatePct}% of calls`],
                ['Invalid format', `≤ ${g.terms.maxSchemaFailPct}% of calls`],
                ['Payout', `${String(g.terms.payoutMultiple)}× spend in broken minutes`],
                ['Epoch cap', usdText(g.terms.epochCapUsd)],
                ['Epoch', `${String(g.terms.epochSeconds / 60)} minutes`],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-[var(--l-dim)]">{k}</dt>
                <dd className="text-right font-mono">{v}</dd>
              </div>
            ))}
          </dl>
          {g.pendingTerms ? (
            <p className="mt-4 text-xs text-[var(--l-amber)]">
              New terms take effect from epoch {g.pendingTerms.fromEpoch}.
            </p>
          ) : null}
          {g.onchainId ? (
            <p className="mt-4 text-xs text-[var(--l-dim)]">On-chain guarantee #{g.onchainId}</p>
          ) : null}
        </div>

        <div className="panel overflow-x-auto p-5 lg:col-span-2">
          <h2 className="font-medium">Epochs with down minutes</h2>
          {notable.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--l-dim)]">None in this range.</p>
          ) : (
            <table className="mt-3 w-full text-left text-xs">
              <thead className="text-[var(--l-dim)]">
                <tr>
                  <th className="py-1.5 pr-3 font-normal">Epoch start (UTC)</th>
                  <th className="py-1.5 pr-3 font-normal">Down</th>
                  <th className="py-1.5 pr-3 font-normal">p95</th>
                  <th className="py-1.5 pr-3 font-normal">Broke</th>
                  <th className="py-1.5 pr-3 font-normal">Paid</th>
                  <th className="py-1.5 font-normal">State</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {notable.map((e) => (
                  <tr key={e.epoch} className="border-t border-[var(--l-line)]">
                    <td className="py-1.5 pr-3">{e.start.slice(0, 16).replace('T', ' ')}</td>
                    <td className="py-1.5 pr-3">{e.downMinutes} min</td>
                    <td className="py-1.5 pr-3">{e.p95LatencyMs ?? '–'} ms</td>
                    <td className="py-1.5 pr-3">{e.breaches.join(', ') || '–'}</td>
                    <td className="py-1.5 pr-3">{usdText(e.payoutUsd)}</td>
                    <td className="py-1.5">{STATE_TEXT[e.state]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="panel mt-6 p-5 text-sm">
        <h2 className="font-medium">Check it from code</h2>
        <pre className="mt-3 overflow-x-auto font-mono text-xs leading-relaxed text-[var(--l-dim)]">
          {`curl https://api.privex.world/v1/guarantees/${g.id}/reliability?range=${range}

import { createBondedClient } from '@bonded/x402-client';
const bonded = createBondedClient({ account, fetch: paidFetch });
const g = await bonded.checkGuarantee('${g.endpointUrl}');`}
        </pre>
      </section>
    </PublicPage>
  );
}
