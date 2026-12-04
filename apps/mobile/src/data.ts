import {
  defaultMeta,
  scanWallet,
  type ChainTip,
  type FeeEstimate,
  type WalletMeta,
  type WalletSnapshot,
  type WalletStatus,
} from '@nacre/wallet-app';
import type { PearlNetwork } from '@nacre/wallet-core';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { walletFetch, walletSession, walletStorage } from './wallet';

const subscribe = (l: () => void) => walletSession.subscribe(l);
const getStatus = () => walletSession.getStatus();

export function useWalletStatus(): WalletStatus {
  return useSyncExternalStore(subscribe, getStatus);
}

/** The node's network, for onboarding (a new wallet is made for the network Nacre serves). */
export function useChainTip() {
  const [tip, setTip] = useState<ChainTip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    walletFetch<ChainTip>('/wallet/tip').then(
      (t) => {
        if (live) setTip(t);
      },
      (e: unknown) => {
        if (live)
          setError(e instanceof Error ? e.message : 'Could not reach the Erica CFO Labs server.');
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const retry = useCallback(() => {
    setError(null);
    setAttempt((a) => a + 1);
  }, []);
  return { tip, error, retry };
}

export interface WalletData {
  tip: ChainTip | null;
  snapshot: WalletSnapshot | null;
  fees: FeeEstimate | null;
  meta: WalletMeta;
  error: string | null;
  refreshing: boolean;
  refresh: () => void;
  saveMeta: (meta: WalletMeta) => Promise<void>;
}

const POLL_MS = 30_000;

/** Balance, coins, history and fees: only public data (addresses and amounts, never keys). */
export function useWalletData(network: PearlNetwork): WalletData {
  const [tip, setTip] = useState<ChainTip | null>(null);
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);
  const [fees, setFees] = useState<FeeEstimate | null>(null);
  const [meta, setMeta] = useState<WalletMeta>(() => defaultMeta(network));
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);

  const refresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    Promise.all([
      walletFetch<ChainTip>('/wallet/tip').then(setTip),
      walletFetch<FeeEstimate>('/wallet/fee-estimate').then(setFees),
      scanWallet(walletSession, walletFetch).then(setSnapshot),
    ])
      .then(
        () => {
          setError(null);
        },
        (e: unknown) => {
          // A lock mid-scan is not an error worth showing.
          if (walletSession.getStatus().state === 'unlocked') {
            setError(e instanceof Error ? e.message : 'Could not load the wallet.');
          }
        },
      )
      .finally(() => {
        running.current = false;
        setRefreshing(false);
      });
  }, []);

  useEffect(() => {
    void walletStorage.get('meta').then((m) => {
      if (m) setMeta(m);
    });
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => {
      clearInterval(t);
    };
  }, [refresh]);

  const saveMeta = useCallback(async (next: WalletMeta) => {
    await walletStorage.set('meta', next);
    setMeta(next);
  }, []);

  return { tip, snapshot, fees, meta, error, refreshing, refresh, saveMeta };
}
