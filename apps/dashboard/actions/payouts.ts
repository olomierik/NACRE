'use server';

import { API_URL } from '@/lib/public-api';

export interface ClaimPlan {
  error?: string;
  claims?: { guaranteeId: string; epoch: number; amountUsd: string; to: string; data: string }[];
  totalUsd?: string;
  relayed?: boolean;
}

/**
 * Asks the API for a buyer's claim calls. Anyone may claim for any buyer: Settlement.claim
 * always pays the buyer's own wallet, so this needs no sign-in. With `relay`, the relayer
 * sends the claims and pays the gas.
 */
export async function claimPayouts(buyer: string, relay: boolean): Promise<ClaimPlan> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(buyer)) return { error: 'Not a wallet address' };
  try {
    const res = await fetch(`${API_URL}/v1/payouts/${buyer}/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ relay }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as Omit<ClaimPlan, 'error'> & {
      error?: { message?: string } | string;
    };
    if (!res.ok) {
      const msg = typeof body.error === 'string' ? body.error : body.error?.message;
      return { error: msg ?? `The API answered ${String(res.status)}` };
    }
    return {
      claims: body.claims ?? [],
      totalUsd: body.totalUsd ?? '0',
      relayed: body.relayed ?? false,
    };
  } catch {
    return { error: 'The API did not answer. Try again in a moment.' };
  }
}
