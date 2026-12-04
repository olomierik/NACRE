'use client';

import type { PearlNetwork } from '@nacre/wallet-core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import {
  defaultMeta,
  scanWallet,
  type ChainTip,
  type FeeEstimate,
  type WalletMeta,
  type WalletStatus,
} from '@nacre/wallet-app';
import { walletFetch } from '@/lib/wallet/chain';
import { walletSession } from '@/lib/wallet/session';
import { walletStorage } from '@/lib/wallet/storage';

const LOADING: WalletStatus = { state: 'loading' };
const subscribe = (listener: () => void) => walletSession.subscribe(listener);
const getStatus = () => walletSession.getStatus();

export function useWalletStatus(): WalletStatus {
  return useSyncExternalStore(subscribe, getStatus, () => LOADING);
}

export function useChainTip() {
  return useQuery({
    queryKey: ['wallet', 'tip'],
    queryFn: () => walletFetch<ChainTip>('/wallet/tip'),
    refetchInterval: 30_000,
  });
}

export function useFeeEstimate() {
  return useQuery({
    queryKey: ['wallet', 'fees'],
    queryFn: () => walletFetch<FeeEstimate>('/wallet/fee-estimate'),
    refetchInterval: 60_000,
  });
}

/** Balance, coins and history. Only public data: addresses and amounts, never keys. */
export function useWalletSnapshot(network: PearlNetwork) {
  return useQuery({
    queryKey: ['wallet', 'snapshot', network],
    queryFn: () => scanWallet(walletSession, walletFetch),
    refetchInterval: 30_000,
    retry: 1,
  });
}

export function useWalletMeta(network: PearlNetwork) {
  return useQuery({
    queryKey: ['wallet', 'meta', network],
    queryFn: async () => (await walletStorage.get('meta')) ?? defaultMeta(network),
    staleTime: Infinity,
  });
}

export function useSaveWalletMeta(network: PearlNetwork) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (meta: WalletMeta) => {
      await walletStorage.set('meta', meta);
      return meta;
    },
    onSuccess: (meta) => {
      qc.setQueryData(['wallet', 'meta', network], meta);
    },
  });
}
