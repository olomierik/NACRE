'use client';

import { ArrowLeftIcon, Loader2Icon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAdminAccount, useAdminMutation } from '@/lib/admin';
import { formatMicros } from '@/lib/money';

const dt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

function StatusCard({ id, status }: { id: string; status: 'active' | 'suspended' }) {
  const [reason, setReason] = useState('');
  const next = status === 'active' ? 'suspended' : 'active';
  const change = useAdminMutation(() => ({
    method: 'POST',
    path: `/api/admin/accounts/${id}/status`,
    body: { status: next, reason },
  }));
  return (
    <Card>
      <CardContent className="grid gap-3">
        <h2 className="font-semibold tracking-tight">
          {status === 'active' ? 'Suspend account' : 'Reactivate account'}
        </h2>
        <p className="text-sm text-muted-foreground">
          {status === 'active'
            ? 'Suspension blocks the dashboard and every API key immediately.'
            : 'Restores dashboard and API access.'}
        </p>
        {change.error && <FormAlert>{change.error.message}</FormAlert>}
        <Input
          aria-label={status === 'active' ? 'Suspension reason' : 'Reactivation reason'}
          placeholder="Reason (goes in the audit log)"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
        <Button
          variant={status === 'active' ? 'destructive' : 'outline'}
          disabled={change.isPending || reason.trim().length < 3}
          onClick={() => {
            change.mutate(undefined, {
              onSuccess: () => {
                setReason('');
              },
            });
          }}
        >
          {change.isPending && <Loader2Icon className="animate-spin" />}
          {status === 'active' ? 'Suspend' : 'Reactivate'}
        </Button>
      </CardContent>
    </Card>
  );
}

function AdjustCard({ id }: { id: string }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  // One key per form fill, so a double click or retry credits once.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const adjust = useAdminMutation(() => ({
    method: 'POST',
    path: `/api/admin/accounts/${id}/adjustments`,
    body: { amountUsd: amount.trim(), reason, idempotencyKey: key },
  }));
  return (
    <Card>
      <CardContent className="grid gap-3">
        <h2 className="font-semibold tracking-tight">Adjust credit</h2>
        <p className="text-sm text-muted-foreground">
          Adds a ledger entry (negative to debit). The reason is shown on the customer&apos;s
          billing history.
        </p>
        {adjust.error && <FormAlert>{adjust.error.message}</FormAlert>}
        {adjust.isSuccess && <FormAlert kind="success">Adjustment recorded.</FormAlert>}
        <div className="grid gap-1.5">
          <Label htmlFor="adj-amount">Amount (USD)</Label>
          <Input
            id="adj-amount"
            className="font-mono"
            placeholder="25 or -3.50"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
            }}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="adj-reason">Reason</Label>
          <Input
            id="adj-reason"
            placeholder="Goodwill credit for outage on Dec 2"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </div>
        <Button
          variant="outline"
          disabled={adjust.isPending || !amount.trim() || reason.trim().length < 3}
          onClick={() => {
            adjust.mutate(undefined, {
              onSuccess: () => {
                setAmount('');
                setReason('');
                setKey(crypto.randomUUID());
              },
            });
          }}
        >
          {adjust.isPending && <Loader2Icon className="animate-spin" />} Record adjustment
        </Button>
      </CardContent>
    </Card>
  );
}

export default function AdminAccountPage() {
  const { id } = useParams<{ id: string }>();
  const account = useAdminAccount(id);
  const a = account.data;
  return (
    <>
      <Link
        href="/dashboard/admin/accounts"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon className="size-4" /> Accounts
      </Link>
      <PageHeader
        title={a?.owner.email ?? 'Account'}
        description={<span className="font-mono text-xs">{id}</span>}
      />
      <AdminGate error={account.error} pending={account.isPending}>
        {a && (
          <div className="grid gap-6">
            <Card>
              <CardContent>
                <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
                  <Info label="Status">
                    <Badge variant={a.status === 'active' ? 'live' : 'destructive'}>
                      {a.status}
                    </Badge>
                  </Info>
                  <Info label="Plan">
                    {a.plan}
                    {a.subscriptionStatus ? ` (${a.subscriptionStatus})` : ''}
                  </Info>
                  <Info label="Balance">
                    <span className="font-mono">{formatMicros(a.balanceMicros)}</span>
                  </Info>
                  <Info label="Reserved now">
                    <span className="font-mono">{formatMicros(a.heldMicros)}</span>
                  </Info>
                  <Info label="Spend · 30d">
                    <span className="font-mono">{formatMicros(a.usage30d.spendMicros)}</span>
                  </Info>
                  <Info label="Our cost · 30d">
                    <span className="font-mono">{formatMicros(a.usage30d.costMicros)}</span>
                  </Info>
                </dl>
              </CardContent>
            </Card>
            <div className="grid gap-6 lg:grid-cols-2">
              <StatusCard id={a.id} status={a.status} />
              <AdjustCard id={a.id} />
            </div>
            <div>
              <h2 className="mb-3 font-semibold tracking-tight">API keys</h2>
              <DataTable
                head={
                  <>
                    <Th>Name</Th>
                    <Th>Prefix</Th>
                    <Th>Last used</Th>
                    <Th>State</Th>
                  </>
                }
              >
                {a.keys.map((k) => (
                  <tr key={k.id}>
                    <Td>{k.name}</Td>
                    <Td mono muted>
                      {k.prefix}…
                    </Td>
                    <Td muted>{k.lastUsedAt ? dt.format(new Date(k.lastUsedAt)) : '—'}</Td>
                    <Td muted>{k.revokedAt ? 'revoked' : 'active'}</Td>
                  </tr>
                ))}
              </DataTable>
              {a.providerKeys.length > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Own provider keys:{' '}
                  {a.providerKeys
                    .map((p) => `${p.provider.name} …${p.last4} (${p.status})`)
                    .join(', ')}
                </p>
              )}
            </div>
            <div>
              <h2 className="mb-3 font-semibold tracking-tight">Recent ledger</h2>
              <DataTable
                head={
                  <>
                    <Th>Date</Th>
                    <Th>Type</Th>
                    <Th>Description</Th>
                    <Th right>Amount</Th>
                  </>
                }
              >
                {a.ledger.map((l) => (
                  <tr key={l.id}>
                    <Td muted>{dt.format(new Date(l.createdAt))}</Td>
                    <Td>{l.type}</Td>
                    <Td mono muted>
                      {l.description ?? '—'}
                    </Td>
                    <Td right mono>
                      {formatMicros(l.amountMicros, { signed: true })}
                    </Td>
                  </tr>
                ))}
              </DataTable>
            </div>
            <div>
              <h2 className="mb-3 font-semibold tracking-tight">Audit trail</h2>
              <DataTable
                head={
                  <>
                    <Th>Date</Th>
                    <Th>Action</Th>
                    <Th>By</Th>
                    <Th>Details</Th>
                  </>
                }
              >
                {a.audit.map((e) => (
                  <tr key={e.id}>
                    <Td muted>{dt.format(new Date(e.createdAt))}</Td>
                    <Td mono>{e.action}</Td>
                    <Td muted>{e.actor ?? '—'}</Td>
                    <Td mono muted className="max-w-96 truncate">
                      {JSON.stringify(e.meta)}
                    </Td>
                  </tr>
                ))}
              </DataTable>
            </div>
          </div>
        )}
      </AdminGate>
    </>
  );
}
