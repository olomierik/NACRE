'use client';

import { useState } from 'react';
import { claimPayouts } from '@/actions/payouts';
import { walletError } from '@/lib/browser-wallet';
import { sendFromWallet } from '@/lib/wallet-send';

const btn =
  'inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50';

/** Claim every claimable payout: from the user's wallet, or through the relayer. */
export function ClaimButtons({ buyer, chainId }: { buyer: string; chainId: number }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(relay: boolean) {
    setError(null);
    setDone(null);
    setBusy(relay ? 'Asking the relayer…' : 'Preparing claims…');
    try {
      const plan = await claimPayouts(buyer, relay);
      if (plan.error) throw new Error(plan.error);
      const claims = plan.claims ?? [];
      if (claims.length === 0) {
        setDone('Nothing to claim right now.');
        return;
      }
      if (relay || plan.relayed) {
        setDone(
          `The relayer will send ${String(claims.length)} claim${claims.length === 1 ? '' : 's'} for $${plan.totalUsd ?? '0'} within a few minutes.`,
        );
        return;
      }
      await sendFromWallet(
        'browser',
        chainId,
        claims.map((c, i) => ({
          to: c.to,
          data: c.data,
          label: `Claim ${String(i + 1)} of ${String(claims.length)}`,
        })),
        setBusy,
      );
      setDone(`Claimed $${plan.totalUsd ?? '0'} USDC to ${buyer}.`);
    } catch (e) {
      setError(walletError(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            void run(false);
          }}
          className={`${btn} bg-[var(--l-cyan)] text-[#05090b] hover:bg-white`}
        >
          {busy ?? 'Claim with my wallet'}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            void run(true);
          }}
          className={`${btn} border border-[var(--l-line)] hover:border-[var(--l-cyan)]`}
        >
          Let the relayer pay the gas
        </button>
      </div>
      <p className="text-xs text-[var(--l-dim)]">
        Either way the USDC goes only to {buyer}; anyone can send the claim.
      </p>
      {error ? <p className="text-sm text-[var(--l-red)]">{error}</p> : null}
      {done ? <p className="text-sm text-[var(--l-green)]">{done}</p> : null}
    </div>
  );
}
