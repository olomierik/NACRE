import { publicEnv } from '@/env';
import { toApiError } from '@/lib/api';

/**
 * Client for the public /wallet API. Requests carry NO Authorization header: the wallet
 * is non-custodial and the server has no reason to tie wallet addresses to a Nacre login.
 */
export interface ChainUtxo {
  txid: string;
  vout: number;
  address: string;
  valueGrains: string;
  scriptHex: string;
  height: number | null;
  confirmations: number;
  coinbase: boolean;
  spendable: boolean;
}

export interface ChainTx {
  txid: string;
  height: number | null;
  time: string | null;
  confirmations: number;
  receivedGrains: string;
  sentGrains: string;
  netGrains: string;
}

export interface FeeEstimate {
  unit: 'grains/vB';
  fast: string;
  normal: string;
  slow: string;
  minRelay: string;
}

export interface ChainTip {
  network: string;
  height: number | null;
  synced: boolean;
}

export type WalletFetch = <T>(path: string, body?: unknown) => Promise<T>;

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
