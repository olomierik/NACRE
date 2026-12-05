'use client';

import { FormAlert } from '@/components/auth/form-bits';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import type { MinerPool, PoolBlockStatus } from '@/lib/miner';

const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const POOL_STATUS: Record<
  PoolBlockStatus,
  { label: string; variant: 'live' | 'soon' | 'muted' }
> = {
  accepted: { label: 'Maturing', variant: 'soon' },
  mature: { label: 'Spendable', variant: 'live' },
  orphaned: { label: 'Orphaned', variant: 'muted' },
};

const shortHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

/** The miner's Nacre mining pool workers and coinbase payouts (GET /api/miner/pool). */
export function PoolPanel({ pool, error }: { pool: MinerPool | undefined; error: Error | null }) {
  if (error) return <FormAlert>{error.message}</FormAlert>;
  if (!pool?.enabled || !pool.stratumUrl) return null;
  const fee = `${String(pool.feeBps / 100)}%`;

  return (
    <section className="mb-8" aria-labelledby="pool-heading">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pool-heading" className="font-semibold">
          Mining pool
        </h2>
        <p className="text-xs text-muted-foreground">
          Paid in PRL inside each block the pool finds, {fee} pool fee. Spendable after 100
          confirmations.
        </p>
      </div>

      <Card className="mb-4">
        <CardContent className="grid gap-2 text-sm">
          <p className="text-muted-foreground">
            To mine in the pool instead of solo, add these to the installer line on your GPU box
            (the worker name is optional):
          </p>
          <pre className="overflow-x-auto rounded-lg border border-white/[0.08] bg-black/30 p-3 font-mono text-xs">
            {`NACRE_POOL_URL=${pool.stratumUrl} NACRE_POOL_WORKER=rig-1`}
          </pre>
          {!pool.address && (
            <p className="text-xs text-warning">
              Set a payout address above: the pool pays the address your miner connects with, and
              this panel shows activity for your payout address.
            </p>
          )}
        </CardContent>
      </Card>

      {pool.totals && (
        <div className="mb-4 grid gap-4 sm:grid-cols-2">
          <Card>
            <CardContent>
              <p className="text-sm text-muted-foreground">Paid, spendable</p>
              <p className="mt-2 font-mono text-2xl tracking-tight">{pool.totals.mature} PRL</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent>
              <p className="text-sm text-muted-foreground">Paid, maturing</p>
              <p className="mt-2 font-mono text-2xl tracking-tight">{pool.totals.maturing} PRL</p>
            </CardContent>
          </Card>
        </div>
      )}

      {pool.address && pool.workers.length === 0 && pool.payouts.length === 0 && (
        <Card className="px-6 py-10 text-center text-sm text-muted-foreground">
          No pool shares from your payout address in the last 24 hours.
        </Card>
      )}

      {pool.workers.length > 0 && (
        <Card className="mb-4 overflow-x-auto p-0">
          <table className="w-full text-sm">
            <caption className="sr-only">Your pool workers, last 24 hours</caption>
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b border-white/8">
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Worker
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  Shares · 1h
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  Shares · 24h
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Last share
                </th>
              </tr>
            </thead>
            <tbody className="[&>tr]:border-b [&>tr]:border-white/[0.04] [&>tr:last-child]:border-0">
              {pool.workers.map((w) => (
                <tr key={w.worker}>
                  <td className="px-4 py-2.5 font-mono text-xs">{w.worker}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs">{w.shares1h}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs">{w.shares24h}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">
                    {timeFmt.format(new Date(w.lastShareAt))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {pool.payouts.length > 0 && (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <caption className="sr-only">Your coinbase payouts from pool blocks</caption>
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b border-white/8">
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Found
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Block
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Status
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  PRL
                </th>
              </tr>
            </thead>
            <tbody className="[&>tr]:border-b [&>tr]:border-white/[0.04] [&>tr:last-child]:border-0">
              {pool.payouts.map((p) => (
                <tr key={p.hash} data-testid="pool-payout-row">
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    {timeFmt.format(new Date(p.foundAt))}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs">
                    {p.height} <span className="text-muted-foreground">{shortHash(p.hash)}</span>
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge variant={POOL_STATUS[p.status].variant}>
                      {POOL_STATUS[p.status].label}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs">{p.amount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  );
}
