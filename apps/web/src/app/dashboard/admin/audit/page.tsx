'use client';

import { Loader2Icon } from 'lucide-react';
import Link from 'next/link';
import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Button } from '@/components/ui/button';
import { useAdminAudit } from '@/lib/admin';

const dt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export default function AdminAuditPage() {
  const audit = useAdminAudit();
  const rows = audit.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every security and admin action, newest first. Entries never contain secrets."
      />
      <AdminGate error={audit.error} pending={audit.isPending}>
        <DataTable
          head={
            <>
              <Th>Time</Th>
              <Th>Action</Th>
              <Th>By</Th>
              <Th>Account</Th>
              <Th>Details</Th>
            </>
          }
        >
          {rows.map((e) => (
            <tr key={e.id}>
              <Td muted className="whitespace-nowrap">
                {dt.format(new Date(e.createdAt))}
              </Td>
              <Td mono>{e.action}</Td>
              <Td muted>{e.actor ?? e.ip ?? '—'}</Td>
              <Td mono>
                {e.accountId ? (
                  <Link
                    href={`/dashboard/admin/accounts/${e.accountId}`}
                    className="hover:underline"
                  >
                    {e.accountId.slice(0, 8)}…
                  </Link>
                ) : (
                  '—'
                )}
              </Td>
              <Td mono muted className="max-w-[28rem] truncate">
                {JSON.stringify(e.meta)}
              </Td>
            </tr>
          ))}
        </DataTable>
        {audit.hasNextPage && (
          <div className="mt-3 text-center">
            <Button
              variant="ghost"
              size="sm"
              disabled={audit.isFetchingNextPage}
              onClick={() => void audit.fetchNextPage()}
            >
              {audit.isFetchingNextPage && <Loader2Icon className="animate-spin" />} Load more
            </Button>
          </div>
        )}
      </AdminGate>
    </>
  );
}
