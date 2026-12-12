import type { Metadata } from 'next';
import Link from 'next/link';
import { LiveFeed } from '@/components/live-feed';
import { PageHeader } from '@/components/ui';
import { requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { filterWhere, parseFilter, toFeed, type FeedFilter } from '@/lib/payments';
import { PAYMENT_SELECT } from '@/lib/queries';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Transactions' };

const DIRECTIONS = [
  { label: 'All', value: undefined },
  { label: 'Spent', value: 'OUTBOUND' },
  { label: 'Earned', value: 'INBOUND' },
] as const;
const STATUSES = [undefined, 'SETTLED', 'AUTHORIZED', 'DENIED', 'FAILED'] as const;

function qs(f: FeedFilter): string {
  const p = new URLSearchParams();
  if (f.direction) p.set('direction', f.direction);
  if (f.status) p.set('status', f.status);
  if (f.agentId) p.set('agent', f.agentId);
  return p.toString();
}

export default async function Transactions({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  await requireProject(projectId);
  const filter = parseFilter(await searchParams);
  const rows = await prisma.payment.findMany({
    where: filterWhere(projectId, filter),
    select: PAYMENT_SELECT,
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const base = `/projects/${projectId}/transactions`;
  const link = (f: FeedFilter) => {
    const q = qs(f);
    return q ? `${base}?${q}` : base;
  };
  const pill = (active: boolean) =>
    cn(
      'rounded-full border px-3 py-1 text-xs whitespace-nowrap',
      active ? 'border-foreground font-medium' : 'text-muted-foreground hover:bg-muted',
    );

  return (
    <div>
      <PageHeader
        title="Transactions"
        description="Every payment your agents made and your endpoints received."
      />
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <div className="flex gap-1.5" role="group" aria-label="Direction">
          {DIRECTIONS.map((d) => (
            <Link
              key={d.label}
              className={pill(filter.direction === d.value)}
              href={link({ ...filter, direction: d.value })}
            >
              {d.label}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Status">
          {STATUSES.map((s) => (
            <Link
              key={s ?? 'any'}
              className={pill(filter.status === s)}
              href={link({ ...filter, status: s })}
            >
              {s ? s.toLowerCase() : 'any status'}
            </Link>
          ))}
        </div>
        {filter.agentId ? (
          <Link className={pill(true)} href={link({ ...filter, agentId: undefined })}>
            One agent ✕
          </Link>
        ) : null}
      </div>
      <LiveFeed projectId={projectId} initial={rows.map(toFeed)} query={qs(filter)} />
    </div>
  );
}
