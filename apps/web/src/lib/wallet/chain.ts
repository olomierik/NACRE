import { publicEnv } from '@/env';
import { toApiError } from '@/lib/api';
import type { WalletFetch } from '@nacre/wallet-app';

/**
 * Client for the public /wallet API. Requests carry NO Authorization header: the wallet
 * is non-custodial and the server has no reason to tie wallet addresses to a Nacre login.
 */
export const walletFetch: WalletFetch = async <T>(path: string, body?: unknown): Promise<T> => {
  const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
    credentials: 'omit',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
};
