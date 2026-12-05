'use client';

import { Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { type AdminMinerRow, useAdminMiners, useAdminMutation } from '@/lib/admin';
import { formatMicros } from '@/lib/money';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function StatusDialog({ miner }: { miner: AdminMinerRow }) {
  const suspend = miner.status === 'active';
  const next = suspend ? 'suspended' : 'active';
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const change = useAdminMutation((v: { reason: string }) => ({
    method: 'POST',
    path: `/api/admin/miners/${miner.id}/status`,
    body: { status: next, reason: v.reason },
  }));

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className={suspend ? 'text-muted-foreground hover:text-destructive' : undefined}
        onClick={() => {
          setReason('');
          change.reset();
          setOpen(true);
        }}
      >
        {suspend ? 'Suspend' : 'Reinstate'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {suspend ? 'Suspend' : 'Reinstate'} {miner.displayName}?
            </DialogTitle>
            <DialogDescription>
              {suspend
                ? 'All of this miner’s endpoints stop receiving checks and traffic.'
                : 'Endpoints come back paused; each must pass onboarding again before it is active.'}
            </DialogDescription>
          </DialogHeader>
          {change.error && <FormAlert>{change.error.message}</FormAlert>}
          <div className="grid gap-1.5">
            <Label htmlFor={`reason-${miner.id}`}>Reason (goes in the audit log)</Label>
            <Textarea
              id={`reason-${miner.id}`}
              maxLength={500}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              variant={suspend ? 'destructive' : 'nacre'}
              disabled={change.isPending || reason.trim().length < 3}
              onClick={() => {
                change.mutate(
                  { reason: reason.trim() },
                  {
                    onSuccess: () => {
                      setOpen(false);
                    },
                  },
                );
              }}
            >
              {change.isPending && <Loader2Icon className="animate-spin" />}{' '}
              {suspend ? 'Suspend miner' : 'Reinstate miner'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Agent endpoints have no URL; the agent refreshes lastSeenAt about once a minute. */
function agentLabel(agent: AdminMinerRow['endpoints'][number]['agent']): string {
  const seen = agent?.lastSeenAt ? Date.parse(agent.lastSeenAt) : 0;
  const live = Boolean(agent?.connectedAt) && Date.now() - seen < 3 * 60_000;
  if (live) return 'Erica CFO Labs agent · connected';
  return seen
    ? `Erica CFO Labs agent · last seen ${dateFmt.format(new Date(seen))}`
    : 'Erica CFO Labs agent · never connected';
}

const endpointVariant = (s: string) =>
  s === 'active' ? 'live' : s === 'suspended' ? 'destructive' : 'soon';

export default function AdminMinersPage() {
  const miners = useAdminMiners();
  const rows = miners.data ?? [];

  return (
    <>
      <PageHeader
        title="Miners"
        description="GPU operators and their endpoints. Suspending a miner suspends every endpoint."
      />
      <AdminGate error={miners.error} pending={miners.isPending}>
        <DataTable
          head={
            <>
              <Th>Miner</Th>
              <Th>Status</Th>
              <Th>Endpoints</Th>
              <Th right>Earned</Th>
              <Th>Payout address</Th>
              <Th>Joined</Th>
              <Th />
            </>
          }
        >
          {rows.map((m) => (
            <tr key={m.id}>
              <Td>
                <div className="font-medium">{m.displayName}</div>
                <div className="text-xs text-muted-foreground">{m.email}</div>
              </Td>
              <Td>
                <Badge variant={m.status === 'active' ? 'live' : 'destructive'}>{m.status}</Badge>
              </Td>
              <Td>
                {m.endpoints.length === 0 ? (
                  <span className="text-muted-foreground">None</span>
                ) : (
                  <ul className="grid gap-1.5">
                    {m.endpoints.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center gap-2">
                        <Badge variant={endpointVariant(e.status)}>{e.status}</Badge>
                        <span className="font-mono text-xs">{e.model ?? '—'}</span>
                        <span className="text-xs text-muted-foreground">
                          trust {Math.round(e.trustScore * 100)}%
                          {e.healthFailures > 0 && ` · ${String(e.healthFailures)} health fails`}
                        </span>
                        <div className="w-full font-mono text-[11px] break-all text-muted-foreground">
                          {e.url ?? agentLabel(e.agent)}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Td>
              <Td right mono>
                {formatMicros(m.earnedMicros)}
              </Td>
              <Td mono className="max-w-56 break-all">
                {m.payoutAddress ?? '—'}
              </Td>
              <Td muted>{dateFmt.format(new Date(m.createdAt))}</Td>
              <Td right>
                <StatusDialog miner={m} />
              </Td>
            </tr>
          ))}
        </DataTable>
        {rows.length === 0 && (
          <p className="mt-4 text-sm text-muted-foreground">No miners have registered yet.</p>
        )}
      </AdminGate>
    </>
  );
}
