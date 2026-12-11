'use client';

import { ArrowDownLeft, ArrowUpRight, ExternalLink } from 'lucide-react';
import { explorerTxUrl, getChain } from '@aetherpay/core/chains';
import { Badge, Table, Td, Th } from '@/components/ui';
import type { FeedPayment } from '@/lib/payments';

const TONE = {
  SETTLED: 'good',
  VERIFIED: 'info',
  AUTHORIZED: 'info',
  DENIED: 'warning',
  FAILED: 'critical',
  CANCELED: 'neutral',
} as const;

function usd(micros: string | null): string {
  if (micros === null) return '—';
  const n = Number(micros) / 1_000_000;
  const digits = n > 0 && n < 0.01 ? 6 : 2;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })}`;
}

function time(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function PaymentTable({
  payments,
  fresh,
}: {
  payments: FeedPayment[];
  fresh?: ReadonlySet<string>;
}) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>Time</Th>
          <Th>Direction</Th>
          <Th>Resource</Th>
          <Th>Network</Th>
          <Th className="text-right">Amount</Th>
          <Th>Status</Th>
          <Th>Transaction</Th>
        </tr>
      </thead>
      <tbody>
        {payments.map((p) => {
          const explorer = p.transaction ? explorerTxUrl(p.network, p.transaction) : undefined;
          return (
            <tr
              key={p.id}
              className={fresh?.has(p.id) ? 'bg-primary/5 transition-colors' : undefined}
            >
              <Td className="whitespace-nowrap text-muted-foreground">{time(p.createdAt)}</Td>
              <Td className="whitespace-nowrap">
                {p.direction === 'OUTBOUND' ? (
                  <span className="inline-flex items-center gap-1">
                    <ArrowUpRight className="size-3.5 text-series-out" aria-hidden />
                    {p.agent?.name ?? 'Agent'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <ArrowDownLeft className="size-3.5 text-series-in" aria-hidden />
                    Earned
                  </span>
                )}
              </Td>
              <Td className="max-w-60">
                <span className="block truncate" title={p.url}>
                  {p.url.replace(/^https?:\/\//, '')}
                </span>
              </Td>
              <Td className="whitespace-nowrap">{getChain(p.network)?.name ?? p.network}</Td>
              <Td className="text-right tabular-nums">{usd(p.amountMicros)}</Td>
              <Td>
                <Badge tone={TONE[p.status as keyof typeof TONE]}>{p.status.toLowerCase()}</Badge>
                {p.denyCode || p.errorReason ? (
                  <p className="mt-1 max-w-56 text-xs text-muted-foreground">
                    {p.denyCode ?? p.errorReason}
                  </p>
                ) : null}
              </Td>
              <Td className="whitespace-nowrap font-mono text-xs">
                {p.transaction ? (
                  explorer ? (
                    <a
                      href={explorer}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 hover:underline"
                    >
                      {p.transaction.slice(0, 8)}… <ExternalLink className="size-3" aria-hidden />
                    </a>
                  ) : (
                    `${p.transaction.slice(0, 8)}…`
                  )
                ) : (
                  '—'
                )}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
