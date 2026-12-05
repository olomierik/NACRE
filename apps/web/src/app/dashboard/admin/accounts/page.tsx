'use client';

import { Loader2Icon, SearchIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAdminAccounts } from '@/lib/admin';
import { formatMicros } from '@/lib/money';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export default function AdminAccountsPage() {
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  // Debounce typing so each keystroke doesn't query.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(input.trim());
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [input]);
  const accounts = useAdminAccounts(q);
  const rows = accounts.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <>
      <PageHeader title="Accounts" description="Find an account by owner email or account id." />
      <div className="relative mb-4 w-full max-w-sm">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search accounts"
          placeholder="Email or account id"
          className="pl-9"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
          }}
        />
      </div>
      <AdminGate error={accounts.error} pending={accounts.isPending}>
        <DataTable
          head={
            <>
              <Th>Owner</Th>
              <Th>Status</Th>
              <Th>Plan</Th>
              <Th right>Balance</Th>
              <Th right>Spend · 30d</Th>
              <Th>Created</Th>
            </>
          }
        >
          {rows.map((a) => (
            <tr key={a.id}>
              <Td>
                <Link
                  href={`/dashboard/admin/accounts/${a.id}`}
                  className="font-medium hover:underline"
                >
                  {a.ownerEmail}
                </Link>
                {a.ownerRole === 'admin' && (
                  <Badge variant="muted" className="ml-2">
                    admin
                  </Badge>
                )}
                <div className="font-mono text-[11px] text-muted-foreground">{a.id}</div>
              </Td>
              <Td>
                <Badge variant={a.status === 'active' ? 'live' : 'destructive'}>{a.status}</Badge>
              </Td>
              <Td muted>{a.plan}</Td>
              <Td right mono>
                {formatMicros(a.balanceMicros, { cents: true })}
              </Td>
              <Td right mono>
                {formatMicros(a.spend30dMicros, { cents: true })}
                <div className="text-[11px] text-muted-foreground">
                  {a.requests30d.toLocaleString()} req
                </div>
              </Td>
              <Td muted>{dateFmt.format(new Date(a.createdAt))}</Td>
            </tr>
          ))}
        </DataTable>
        {rows.length === 0 && (
          <p className="mt-4 text-sm text-muted-foreground">No accounts match.</p>
        )}
        {accounts.hasNextPage && (
          <div className="mt-3 text-center">
            <Button
              variant="ghost"
              size="sm"
              disabled={accounts.isFetchingNextPage}
              onClick={() => void accounts.fetchNextPage()}
            >
              {accounts.isFetchingNextPage && <Loader2Icon className="animate-spin" />} Load more
            </Button>
          </div>
        )}
      </AdminGate>
    </>
  );
}
