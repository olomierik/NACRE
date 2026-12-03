import type { PearlNetwork } from '@nacre/wallet-core';
import { FlaskConicalIcon } from 'lucide-react';
import { networkBanner } from '@/lib/wallet/guards';

/** Mistake-proofing rule 7: test networks look clearly different. */
export function NetworkBanner({ network }: { network: PearlNetwork }) {
  const banner = networkBanner(network);
  if (!banner) return null;
  return (
    <div
      role="note"
      className="mb-6 flex items-center gap-2.5 rounded-lg border border-orange-400/40 bg-orange-500/15 px-4 py-3 text-sm font-medium text-orange-200"
    >
      <FlaskConicalIcon className="size-4 shrink-0" aria-hidden />
      {banner.text}
    </div>
  );
}
