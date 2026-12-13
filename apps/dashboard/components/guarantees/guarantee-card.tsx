import type { GuaranteeView } from '@aetherpay/db';
import Link from 'next/link';

/** Status line and tone for a guarantee, as listings show it. */
export function bondBadge(g: Pick<GuaranteeView, 'bonded' | 'status'>): {
  text: string;
  className: string;
} {
  if (g.bonded)
    return { text: 'Bonded', className: 'bg-[var(--l-green)]/15 text-[var(--l-green)]' };
  if (g.status === 'PAUSED')
    return { text: 'Paused', className: 'bg-[var(--l-dim)]/15 text-[var(--l-dim)]' };
  return { text: 'Under-bonded', className: 'bg-[var(--l-red)]/15 text-[var(--l-red)]' };
}

export function BondBadge({ g }: { g: Pick<GuaranteeView, 'bonded' | 'status'> }) {
  const b = bondBadge(g);
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${b.className}`}>
      {b.text}
    </span>
  );
}

function money(v: string): string {
  return `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

/** One bonded API: its bond, its promises and its last 30 days. */
export function GuaranteeCard({ g }: { g: GuaranteeView }) {
  const s = g.score30d;
  return (
    <Link
      href={`/guarantees/${g.id}`}
      className="panel block p-5 transition-colors hover:border-[var(--l-cyan)]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">{g.name}</p>
          <p className="truncate text-xs text-[var(--l-dim)]">{g.provider.name}</p>
        </div>
        <BondBadge g={g} />
      </div>
      <p className="mt-4 font-mono text-2xl tabular-nums">{money(g.bondUsd)}</p>
      <p className="text-xs text-[var(--l-dim)]">USDC bond on Base</p>
      <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
        <div>
          <dt className="text-[var(--l-dim)]">Uptime promised</dt>
          <dd className="font-mono">{g.terms.uptimePct}%</dd>
        </div>
        <div>
          <dt className="text-[var(--l-dim)]">p95 response</dt>
          <dd className="font-mono">≤ {g.terms.p95LatencyMs} ms</dd>
        </div>
        <div>
          <dt className="text-[var(--l-dim)]">Pays back</dt>
          <dd className="font-mono">{g.terms.payoutMultiple}× spend</dd>
        </div>
        <div>
          <dt className="text-[var(--l-dim)]">30 days</dt>
          <dd className="font-mono">{s?.uptimePct ? `${s.uptimePct}% up` : 'no history'}</dd>
        </div>
      </dl>
    </Link>
  );
}
