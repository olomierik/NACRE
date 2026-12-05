'use client';

import { useQuery } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { FormAlert } from '@/components/auth/form-bits';
import { Badge } from '@/components/ui/badge';
import { POOL_STATUS } from '@/components/miner/pool-panel';
import { publicEnv } from '@/env';
import type { PoolBlockStatus } from '@/lib/miner';

/** Shape of GET /api/pool (apps/api/src/modules/pool/routes.ts). */
interface PoolStats {
  enabled: boolean;
  stratumUrl: string | null;
  feeBps: number;
  coinbaseMaturity: number;
  workers1h: number;
  miners1h: number;
  shares1h: number;
  blocksFound: number;
  blocks: Array<{
    height: number;
    hash: string;
    reward: string;
    status: PoolBlockStatus;
    foundAt: string;
  }>;
}

async function fetchStats(): Promise<PoolStats> {
  const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}/api/pool`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Pool stats could not be loaded (${String(res.status)}).`);
  return ((await res.json()) as { data: PoolStats }).data;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-2 font-mono text-2xl tracking-tight">{value}</p>
    </div>
  );
}

export function PoolStatsView() {
  const q = useQuery({ queryKey: ['pool'], queryFn: fetchStats, refetchInterval: 60_000 });
  if (q.error) {
    return (
      <div className="mt-10">
        <FormAlert>{q.error.message}</FormAlert>
      </div>
    );
  }
  if (q.isPending) {
    return <Loader2Icon className="mx-auto mt-16 size-5 animate-spin" aria-label="Loading" />;
  }
  const s = q.data;
  if (!s.enabled || !s.stratumUrl) {
    return (
      <p className="mt-10 rounded-xl border border-white/[0.08] bg-white/[0.02] p-6 text-sm text-muted-foreground">
        The pool is not open yet. Until it is, the Erica CFO Labs agent mines solo with a local
        Pearl node.
      </p>
    );
  }

  return (
    <>
      <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Miners · 1h" value={s.miners1h.toLocaleString()} />
        <Stat label="Workers · 1h" value={s.workers1h.toLocaleString()} />
        <Stat label="Shares · 1h" value={s.shares1h.toLocaleString()} />
        <Stat label="Blocks found" value={s.blocksFound.toLocaleString()} />
      </div>

      <section className="mt-12 grid gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-6">
        <h2 className="text-lg font-semibold">Connect</h2>
        <p className="text-sm text-muted-foreground">
          Run the Erica CFO Labs agent installer on your GPU box with these added. Your miner signs
          in as <code>&lt;your Pearl address&gt;.&lt;worker&gt;</code>, and block rewards go
          straight to that address.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-white/[0.08] bg-black/30 p-3 font-mono text-xs">
          {`NACRE_POOL_URL=${s.stratumUrl} NACRE_POOL_WORKER=rig-1`}
        </pre>
        <p className="text-sm text-muted-foreground">
          Pool fee: {String(s.feeBps / 100)}% of each block, paid in the same coinbase. Rewards are
          spendable after {s.coinbaseMaturity} confirmations.
        </p>
        <p className="text-sm text-muted-foreground">
          Using Pearl&apos;s gateway directly? Set <code>POOL_STRATUM_URL</code> to the address
          above, <code>POOL_ADDRESS</code> to your Pearl address and, optionally,{' '}
          <code>POOL_WORKER</code>.
        </p>
      </section>

      <section className="mt-12">
        <h2 className="text-lg font-semibold">Recent blocks</h2>
        {s.blocks.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">The pool has not found a block yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-white/[0.08]">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Blocks the pool found, newest first</caption>
              <thead className="border-b border-white/[0.08] bg-white/[0.02] text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Height
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Hash
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Reward (PRL)
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Found
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.blocks.map((b) => (
                  <tr key={b.hash} className="border-b border-white/[0.04] last:border-0">
                    <td className="px-4 py-3 font-mono">{b.height}</td>
                    <td className="max-w-56 truncate px-4 py-3 font-mono text-xs text-muted-foreground">
                      {b.hash}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{b.reward}</td>
                    <td className="px-4 py-3">
                      <Badge variant={POOL_STATUS[b.status].variant}>
                        {POOL_STATUS[b.status].label}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                      {timeFmt.format(new Date(b.foundAt))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
