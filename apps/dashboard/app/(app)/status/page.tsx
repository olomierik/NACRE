import type { Metadata } from 'next';
import { PublicPage } from '@/components/public-page';
import { INCIDENTS } from '@/lib/incidents';
import { publicGet } from '@/lib/public-api';

export const metadata: Metadata = { title: 'Status' };
export const dynamic = 'force-dynamic';

interface Status {
  ok: boolean;
  checkedAt: string;
  checks: { name: string; ok: boolean; detail: string }[];
}

export default async function StatusPage() {
  const s = await publicGet<Status>('/v1/public/status', 0);
  const allOk = s?.ok ?? false;
  return (
    <PublicPage
      label="Status"
      title={
        s ? (allOk ? 'All systems working' : 'Some systems need attention') : 'API not answering'
      }
      intro={
        s ? (
          <>
            Checked {new Date(s.checkedAt).toLocaleString('en-US', { timeZone: 'UTC' })} UTC. This
            page re-checks on every visit.
          </>
        ) : (
          <>
            The API did not answer this check. Paper and LIVE orders cannot be placed until it does.
          </>
        )
      }
      width="max-w-4xl"
    >
      <div className="panel divide-y divide-[var(--l-line)]">
        {(s?.checks ?? [{ name: 'API', ok: false, detail: 'Not answering' }]).map((c) => (
          <div key={c.name} className="flex items-center justify-between px-5 py-4">
            <span className="flex items-center gap-3">
              <span
                className={`inline-block size-2.5 rounded-full ${c.ok ? 'bg-[var(--l-green)]' : 'bg-[var(--l-red)]'}`}
                aria-hidden
              />
              {c.name}
            </span>
            <span className="text-sm text-[var(--l-dim)]">{c.detail}</span>
          </div>
        ))}
      </div>

      <h2 className="mt-12 text-xl font-semibold">Incident history</h2>
      {INCIDENTS.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--l-dim)]">No incidents recorded.</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {INCIDENTS.map((i) => (
            <li key={i.date + i.title} className="panel p-5">
              <p className="text-xs text-[var(--l-dim)]">{i.date}</p>
              <p className="mt-1 font-medium">{i.title}</p>
              <p className="mt-1 text-sm text-[var(--l-dim)]">{i.summary}</p>
            </li>
          ))}
        </ul>
      )}
    </PublicPage>
  );
}
