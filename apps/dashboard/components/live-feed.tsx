'use client';

import { useEffect, useState } from 'react';
import { PaymentTable } from '@/components/payment-table';
import { EmptyState } from '@/components/ui';
import type { FeedPayment } from '@/lib/payments';

const MAX_ROWS = 200;

export function LiveFeed({
  projectId,
  initial,
  query,
}: {
  projectId: string;
  initial: FeedPayment[];
  query: string;
}) {
  const [rows, setRows] = useState(initial);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<'connecting' | 'live' | 'offline'>('connecting');

  useEffect(() => {
    setRows(initial);
  }, [initial]);

  useEffect(() => {
    const es = new EventSource(`/api/projects/${projectId}/feed${query ? `?${query}` : ''}`);
    es.onopen = () => {
      setState('live');
    };
    es.onerror = () => {
      setState(es.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
    };
    es.addEventListener('payment', (e: MessageEvent<string>) => {
      const p = JSON.parse(e.data) as FeedPayment;
      setRows((prev) => {
        const without = prev.filter((r) => r.id !== p.id);
        return [p, ...without]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, MAX_ROWS);
      });
      setFresh((prev) => new Set(prev).add(p.id));
      setTimeout(() => {
        setFresh((prev) => {
          const next = new Set(prev);
          next.delete(p.id);
          return next;
        });
      }, 4000);
    });
    return () => {
      es.close();
    };
  }, [projectId, query]);

  return (
    <div>
      <p className="mb-3 flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
        <span
          className={`size-2 rounded-full ${state === 'live' ? 'bg-good' : state === 'connecting' ? 'bg-warning' : 'bg-critical'}`}
          aria-hidden
        />
        {state === 'live'
          ? 'Live'
          : state === 'connecting'
            ? 'Connecting…'
            : 'Offline, refresh to retry'}
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No payments yet">New payments appear here as they happen.</EmptyState>
      ) : (
        <PaymentTable payments={rows} fresh={fresh} />
      )}
    </div>
  );
}
