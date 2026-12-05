'use client';

import { formatPrl } from '@nacre/wallet-core';
import { ArrowDownLeftIcon, ArrowUpRightIcon, Loader2Icon, RefreshCwIcon } from 'lucide-react';
import { useState } from 'react';
import { CopyButton } from '@/components/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { ChainTip } from '@nacre/wallet-app';
import type { WalletSnapshot } from '@nacre/wallet-app';

const HISTORY_PAGE = 25;
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Prl({ grains, signed = false }: { grains: bigint; signed?: boolean }) {
  const sign = signed && grains > 0n ? '+' : '';
  return (
    <span className="font-mono tabular-nums">
      {sign}
      {formatPrl(grains)} <span className="text-muted-foreground">PRL</span>
    </span>
  );
}

export function Overview({
  snapshot,
  tip,
  refreshing,
  onRefresh,
}: {
  snapshot: WalletSnapshot;
  tip: ChainTip | undefined;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const total = snapshot.confirmedGrains + snapshot.pendingGrains;
  const rows = showAll ? snapshot.history : snapshot.history.slice(0, HISTORY_PAGE);
  const immature = total - snapshot.spendableGrains;
  return (
    <div className="grid gap-6">
      <Card>
        <CardContent className="flex flex-wrap items-end justify-between gap-6 pt-6">
          <div>
            <p className="text-sm text-muted-foreground">Balance</p>
            <p className="mt-1 text-3xl font-semibold tracking-tight">
              <Prl grains={total} />
            </p>
            <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
              <div>
                <dt className="inline">Spendable: </dt>
                <dd className="inline text-foreground">
                  <Prl grains={snapshot.spendableGrains} />
                </dd>
              </div>
              {snapshot.pendingGrains > 0n && (
                <div>
                  <dt className="inline">Pending: </dt>
                  <dd className="inline text-foreground">
                    <Prl grains={snapshot.pendingGrains} />
                  </dd>
                </div>
              )}
              {immature > 0n && (
                <div title="Mining rewards can be spent after 100 confirmations.">
                  <dt className="inline">Maturing rewards: </dt>
                  <dd className="inline text-foreground">
                    <Prl grains={immature} />
                  </dd>
                </div>
              )}
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">
              No USD estimate yet: Erica CFO Labs has no PRL price source.
            </p>
          </div>
          <div className="text-right text-xs text-muted-foreground">
            <Button variant="outline" size="sm" onClick={onRefresh} disabled={refreshing}>
              {refreshing ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />} Refresh
            </Button>
            {tip && (
              <p className="mt-2">
                Block {tip.height ?? '—'}
                {!tip.synced && (
                  <span className="text-amber-300">
                    {tip.nodeSynced === false
                      ? ` · syncing with the network${
                          tip.networkHeight ? ` (of ${String(tip.networkHeight)})` : ''
                        }; balances may be incomplete`
                      : ' · index catching up'}
                  </span>
                )}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {snapshot.history.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No transactions yet. Use Receive to get your address.
            </p>
          ) : (
            <ul className="divide-y divide-white/[0.06]">
              {rows.map((t) => {
                const net = BigInt(t.netGrains);
                const incoming = net >= 0n;
                return (
                  <li key={t.txid} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                    <span
                      className={incoming ? 'text-success' : 'text-muted-foreground'}
                      aria-label={incoming ? 'Received' : 'Sent'}
                    >
                      {incoming ? (
                        <ArrowDownLeftIcon className="size-4" />
                      ) : (
                        <ArrowUpRightIcon className="size-4" />
                      )}
                    </span>
                    <span className="min-w-36 font-medium">
                      <Prl grains={net} signed />
                    </span>
                    <span className="flex items-center gap-1 font-mono text-xs text-muted-foreground">
                      {t.txid.slice(0, 10)}…{t.txid.slice(-6)}
                      <CopyButton value={t.txid} iconOnly label="Copy transaction ID" />
                    </span>
                    <span className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
                      {t.time && dateFmt.format(new Date(t.time))}
                      {t.confirmations === 0 ? (
                        <Badge variant="soon">Pending</Badge>
                      ) : (
                        <span>
                          {t.confirmations} confirmation{t.confirmations === 1 ? '' : 's'}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {!showAll && snapshot.history.length > HISTORY_PAGE && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2"
              onClick={() => {
                setShowAll(true);
              }}
            >
              Show all {snapshot.history.length} transactions
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
