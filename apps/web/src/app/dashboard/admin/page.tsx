'use client';

import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { useAdminOverview } from '@/lib/admin';
import { formatMicros } from '@/lib/money';

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card>
      <CardContent>
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-2 font-mono text-2xl tracking-tight">{value}</p>
        {note && <p className="mt-1 text-xs text-muted-foreground/70">{note}</p>}
      </CardContent>
    </Card>
  );
}

export default function AdminConsolePage() {
  const o = useAdminOverview();
  const d = o.data;
  return (
    <>
      <PageHeader title="Admin console" description="Platform health over the last 24 hours." />
      <AdminGate error={o.error} pending={o.isPending}>
        {d && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                label="Revenue · 24h"
                value={formatMicros(d.last24h.revenueMicros, { cents: true })}
                note={`incl. ${formatMicros(d.last24h.byokFeeMicros)} BYOK fees`}
              />
              <Stat
                label="Gross margin · 24h"
                value={formatMicros(d.last24h.grossMarginMicros, { cents: true })}
                note={`provider cost ${formatMicros(d.last24h.costMicros, { cents: true })}`}
              />
              <Stat
                label="Requests · 24h"
                value={d.last24h.requests.toLocaleString()}
                note={`${d.last24h.errors.toLocaleString()} failed`}
              />
              <Stat
                label="Accounts"
                value={d.accounts.toLocaleString()}
                note={`${d.users.toLocaleString()} users · ${d.suspendedAccounts.toLocaleString()} suspended`}
              />
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                label="Served by miners · 24h"
                value={d.miners24h.requests.toLocaleString()}
                note={
                  d.last24h.requests > 0
                    ? `${String(Math.round((d.miners24h.requests / d.last24h.requests) * 100))}% of requests`
                    : 'No requests yet'
                }
              />
              <Stat
                label="Miner earnings · 24h"
                value={formatMicros(d.miners24h.earnedMicros)}
                note={`of ${formatMicros(d.miners24h.revenueMicros)} paid by developers`}
              />
            </div>
            <h2 className="mt-8 mb-3 font-semibold tracking-tight">Providers</h2>
            <DataTable
              head={
                <>
                  <Th>Provider</Th>
                  <Th>Status</Th>
                  <Th>Resale</Th>
                  <Th>Platform key</Th>
                  <Th right>Requests · 24h</Th>
                  <Th right>Error rate</Th>
                </>
              }
            >
              {d.providers.map((p) => {
                const rate = p.requests24h ? (p.errors24h / p.requests24h) * 100 : 0;
                return (
                  <tr key={p.slug}>
                    <Td>
                      {p.name}{' '}
                      <span className="font-mono text-xs text-muted-foreground">{p.slug}</span>
                    </Td>
                    <Td>
                      <Badge variant={p.status === 'active' ? 'live' : 'soon'}>{p.status}</Badge>
                    </Td>
                    <Td muted>{p.resaleAllowed ? 'On' : 'Off'}</Td>
                    <Td muted>{p.hasPlatformKey ? 'Set' : '—'}</Td>
                    <Td right mono>
                      {p.requests24h.toLocaleString()}
                    </Td>
                    <Td right mono className={rate >= 5 ? 'text-destructive' : ''}>
                      {p.requests24h ? `${rate.toFixed(1)}%` : '—'}
                    </Td>
                  </tr>
                );
              })}
            </DataTable>
          </>
        )}
      </AdminGate>
    </>
  );
}
