'use client';

import { Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { AdminGate, DataTable, Td, Th } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { CopyButton } from '@/components/copy-button';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type AdminFeeRefund, useAdminFeeRefunds, useAdminMutation } from '@/lib/admin';

const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Robinhood Chain explorers (https://docs.robinhood.com/chain/connecting). */
const explorer = (chainId: number) =>
  chainId === 46630
    ? 'https://explorer.testnet.chain.robinhood.com'
    : 'https://robinhoodchain.blockscout.com';

function MarkSent({ refund }: { refund: AdminFeeRefund }) {
  const [hash, setHash] = useState('');
  const mark = useAdminMutation((txHash: string) => ({
    method: 'POST',
    path: `/api/admin/listing-fee/refunds/${refund.id}/sent`,
    body: { txHash },
  }));
  return (
    <form
      className="flex min-w-72 flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        mark.mutate(hash.trim());
      }}
    >
      <div className="flex gap-1.5">
        <Input
          aria-label={`Refund transaction hash for ${refund.miner.displayName}`}
          className="h-8 font-mono text-xs"
          placeholder="0x… refund tx hash"
          value={hash}
          onChange={(e) => {
            setHash(e.target.value);
          }}
          required
        />
        <Button type="submit" size="sm" disabled={mark.isPending}>
          {mark.isPending && <Loader2Icon className="animate-spin" />} Verify
        </Button>
      </div>
      {mark.error && <FormAlert>{mark.error.message}</FormAlert>}
    </form>
  );
}

export default function Page() {
  const [status, setStatus] = useState<'due' | 'sent'>('due');
  const q = useAdminFeeRefunds(status);
  return (
    <>
      <PageHeader
        title="Listing fees"
        description="ETH refunds owed to GPU owners. Send each from the offline fee wallet on Robinhood Chain, then paste the transaction hash: the API checks it pays the owner at least the amount owed."
      />
      <div className="mb-4 flex gap-1">
        {(['due', 'sent'] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={status === s ? 'default' : 'ghost'}
            onClick={() => {
              setStatus(s);
            }}
          >
            {s === 'due' ? 'To send' : 'Sent'}
          </Button>
        ))}
      </div>
      <AdminGate error={q.error} pending={q.isPending}>
        {q.data && q.data.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {status === 'due' ? 'No refunds to send.' : 'No refunds sent yet.'}
          </p>
        ) : (
          <DataTable
            head={
              <>
                <Th>Owed since</Th>
                <Th>Miner</Th>
                <Th>Reason</Th>
                <Th right>Amount</Th>
                <Th>Send to</Th>
                <Th>{status === 'due' ? 'Refund transaction' : 'Sent'}</Th>
              </>
            }
          >
            {q.data?.data.map((r) => (
              <tr key={r.id}>
                <Td muted>{timeFmt.format(new Date(r.createdAt))}</Td>
                <Td>{r.miner.displayName}</Td>
                <Td>
                  <Badge variant="muted">
                    {r.reason === 'never_live' ? 'Never live' : 'Delisted'}
                  </Badge>
                </Td>
                <Td right mono>
                  {r.eth} ETH
                  <CopyButton value={r.eth} label="Copy amount" iconOnly className="ml-1" />
                </Td>
                <Td mono>
                  <span className="break-all">{r.toAddress}</span>
                  <CopyButton value={r.toAddress} label="Copy address" iconOnly className="ml-1" />
                </Td>
                <Td>
                  {r.status === 'due' ? (
                    <MarkSent refund={r} />
                  ) : (
                    <a
                      className="font-mono text-xs underline-offset-2 hover:underline"
                      href={`${explorer(q.data.chainId)}/tx/${r.txHash ?? ''}`}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      {r.txHash?.slice(0, 10)}… ·{' '}
                      {r.sentAt ? timeFmt.format(new Date(r.sentAt)) : ''}
                    </a>
                  )}
                </Td>
              </tr>
            ))}
          </DataTable>
        )}
      </AdminGate>
    </>
  );
}
