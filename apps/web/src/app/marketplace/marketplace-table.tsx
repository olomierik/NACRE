'use client';

import { useQuery } from '@tanstack/react-query';
import { Loader2Icon } from 'lucide-react';
import { FormAlert } from '@/components/auth/form-bits';
import { publicEnv } from '@/env';

/** Shape of GET /api/marketplace (apps/api/src/modules/marketplace/routes.ts). */
interface MarketListing {
  id: string;
  model: { slug: string; displayName: string };
  priceIn: string;
  priceOut: string;
  listPriceIn: string;
  listPriceOut: string;
  gpus: Array<{ name: string; memoryMiB: number }> | null;
  trustScore: number;
  requests30d: number;
  listedAt: string;
}

async function fetchListings(): Promise<MarketListing[]> {
  const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}/api/marketplace`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`The marketplace could not be loaded (${String(res.status)}).`);
  return ((await res.json()) as { data: MarketListing[] }).data;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function gpuLabel(gpus: MarketListing['gpus']): string {
  if (!gpus) return 'Not reported';
  if (gpus.length === 0) return '—';
  const first = gpus[0];
  const name = first ? `${first.name} · ${String(Math.round(first.memoryMiB / 1024))} GiB` : '';
  return gpus.length > 1 ? `${String(gpus.length)} × ${name}` : name;
}

export function MarketplaceTable() {
  const q = useQuery({
    queryKey: ['marketplace'],
    queryFn: fetchListings,
    refetchInterval: 60_000,
  });
  if (q.error) {
    return (
      <div className="mt-10">
        <FormAlert>{q.error.message}</FormAlert>
      </div>
    );
  }
  if (q.isPending) {
    return (
      <Loader2Icon className="mx-auto mt-16 size-5 animate-spin" aria-label="Loading listings" />
    );
  }
  if (q.data.length === 0) {
    return (
      <p className="mt-10 rounded-xl border border-white/[0.08] bg-white/[0.02] p-6 text-sm text-muted-foreground">
        No GPUs are listed right now. Requests for open models are served by our platform providers
        in the meantime.
      </p>
    );
  }
  return (
    <div className="mt-10 overflow-x-auto rounded-xl border border-white/[0.08]">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">
          Live GPU listings, with prices in US dollars per 1M tokens
        </caption>
        <thead className="border-b border-white/[0.08] bg-white/[0.02] text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">
              Model
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              GPU
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium">
              Input / 1M
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium">
              Output / 1M
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium">
              Trust
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium">
              Requests · 30d
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Listed
            </th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((l) => (
            <tr key={l.id} className="border-b border-white/[0.04] last:border-0">
              <td className="px-4 py-3">
                <span className="block">{l.model.displayName}</span>
                <span className="font-mono text-xs text-muted-foreground">{l.model.slug}</span>
              </td>
              <td className="px-4 py-3">{gpuLabel(l.gpus)}</td>
              <td className="px-4 py-3 text-right font-mono">
                ${l.priceIn}
                {l.priceIn !== l.listPriceIn && (
                  <span className="block text-xs text-muted-foreground line-through">
                    ${l.listPriceIn}
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-right font-mono">
                ${l.priceOut}
                {l.priceOut !== l.listPriceOut && (
                  <span className="block text-xs text-muted-foreground line-through">
                    ${l.listPriceOut}
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-right font-mono">{Math.round(l.trustScore * 100)}%</td>
              <td className="px-4 py-3 text-right font-mono">{l.requests30d.toLocaleString()}</td>
              <td className="px-4 py-3 text-muted-foreground">
                {dateFmt.format(new Date(l.listedAt))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
