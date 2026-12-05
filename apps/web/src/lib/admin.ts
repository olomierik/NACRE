'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './api';

export interface AdminOverview {
  users: number;
  accounts: number;
  suspendedAccounts: number;
  last24h: {
    requests: number;
    errors: number;
    revenueMicros: string;
    costMicros: string;
    byokFeeMicros: string;
    grossMarginMicros: string;
  };
  miners24h: { requests: number; revenueMicros: string; earnedMicros: string };
  providers: {
    slug: string;
    name: string;
    status: ProviderStatus;
    resaleAllowed: boolean;
    hasPlatformKey: boolean;
    requests24h: number;
    errors24h: number;
  }[];
}

export type ProviderStatus = 'active' | 'paused' | 'suspended';
export type Adapter = 'openai_compat' | 'anthropic' | 'gemini';

export interface AdminProvider {
  id: string;
  slug: string;
  name: string;
  adapter: Adapter;
  kind: 'platform' | 'miner';
  baseUrl: string;
  status: ProviderStatus;
  resaleAllowed: boolean;
  platformKeyLast4: string | null;
  firstTokenTimeoutMs: number;
  unsupportedParams: string[];
  routes: number;
}

export interface AdminRoute {
  providerSlug: string;
  providerName: string;
  upstreamModelName: string;
  costInPer1M: string;
  costOutPer1M: string;
  active: boolean;
  belowCost: boolean;
}

export interface AdminModel {
  id: string;
  slug: string;
  displayName: string;
  vendor: string;
  family: string | null;
  contextLength: number;
  maxOutputTokens: number;
  /** USD per 1M tokens, exact decimal strings. */
  inputPricePer1M: string;
  outputPricePer1M: string;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsJsonMode: boolean;
  active: boolean;
  minerModelName: string | null;
  routes: AdminRoute[];
}

export interface AdminAlias {
  alias: string;
  description: string | null;
  models: string[];
}

export interface AdminAccountRow {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  ownerEmail: string;
  ownerRole: string;
  plan: string;
  balanceMicros: string;
  spend30dMicros: string;
  requests30d: number;
  createdAt: string;
}

export interface AdminAuditRow {
  id: string;
  action: string;
  actor: string | null;
  accountId?: string | null;
  target?: string | null;
  meta: unknown;
  ip?: string | null;
  createdAt: string;
}

export interface AdminAccountDetail {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  createdAt: string;
  owner: { id: string; email: string; role: string; createdAt: string };
  plan: string;
  subscriptionStatus: string | null;
  stripeCustomerId: string | null;
  balanceMicros: string;
  heldMicros: string;
  usage30d: { requests: number; spendMicros: string; costMicros: string };
  keys: {
    id: string;
    name: string;
    prefix: string;
    lastUsedAt: string | null;
    revokedAt: string | null;
    createdAt: string;
  }[];
  providerKeys: { provider: { slug: string; name: string }; last4: string; status: string }[];
  ledger: {
    id: string;
    type: string;
    amountMicros: string;
    description: string | null;
    createdAt: string;
  }[];
  audit: AdminAuditRow[];
}

export interface AdminMinerRow {
  id: string;
  /** All-time miner_earning total, micro-dollars. */
  earnedMicros: string;
  displayName: string;
  email: string;
  payoutAddress: string | null;
  status: 'active' | 'suspended';
  createdAt: string;
  endpoints: {
    id: string;
    name: string;
    connection: 'https' | 'agent';
    /** Null for agent endpoints (no public address). */
    url: string | null;
    agent: { connectedAt: string | null; lastSeenAt: string | null } | null;
    model: string | null;
    status: ProviderStatus;
    onboarded: boolean;
    trustScore: number;
    healthFailures: number;
    lastHealthAt: string | null;
  }[];
}

export type PayoutBatchStatus =
  'draft' | 'approved' | 'signing' | 'broadcast' | 'confirmed' | 'failed' | 'cancelled';

export interface AdminPayoutBatchRow {
  id: string;
  status: PayoutBatchStatus;
  payouts: number;
  /** Integer micro-dollars / grains, as strings. */
  totalMicros: string;
  totalGrains: string | null;
  usdMicrosPerPrl: string | null;
  txid: string | null;
  createdAt: string;
  approvedAt: string | null;
  confirmedAt: string | null;
  failureReason: string | null;
}

export interface AdminPayouts {
  config: {
    configured: boolean;
    signerPublicKey: string | null;
    network: string;
    minPayoutMicros: string;
    addressHoldHours: number;
    confirmations: number;
    nextBatchAt: string;
  };
  hotWallet: { addresses: string[]; totalGrains: string; spendableGrains: string } | null;
  batches: AdminPayoutBatchRow[];
}

export interface AdminPayoutBatch extends Omit<AdminPayoutBatchRow, 'payouts'> {
  feeGrains: string | null;
  broadcastAt: string | null;
  payouts: {
    id: string;
    minerId: string;
    minerName: string;
    email: string;
    address: string;
    amountMicros: string;
    amountGrains: string | null;
    firstPayout: boolean;
    status:
      'pending' | 'approved' | 'broadcast' | 'confirmed' | 'failed' | 'excluded' | 'cancelled';
  }[];
  history: { action: string; actorUserId: string | null; meta: unknown; createdAt: string }[];
}

const k = {
  miners: ['admin', 'miners'] as const,
  payouts: ['admin', 'payouts'] as const,
  payoutBatch: (id: string) => ['admin', 'payouts', id] as const,
  overview: ['admin', 'overview'] as const,
  providers: ['admin', 'providers'] as const,
  models: ['admin', 'models'] as const,
  accounts: (q: string) => ['admin', 'accounts', q] as const,
  account: (id: string) => ['admin', 'account', id] as const,
  audit: ['admin', 'audit'] as const,
};

const send = <T>(method: string, path: string, body?: unknown) =>
  apiFetch<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const useAdminOverview = () =>
  useQuery({
    queryKey: k.overview,
    queryFn: async () => (await apiFetch<{ data: AdminOverview }>('/api/admin/overview')).data,
    retry: false,
  });

export const useAdminProviders = () =>
  useQuery({
    queryKey: k.providers,
    queryFn: async () => (await apiFetch<{ data: AdminProvider[] }>('/api/admin/providers')).data,
    retry: false,
  });

export const useAdminModels = () =>
  useQuery({
    queryKey: k.models,
    queryFn: () => apiFetch<{ data: AdminModel[]; aliases: AdminAlias[] }>('/api/admin/models'),
    retry: false,
  });

export const useAdminMiners = () =>
  useQuery({
    queryKey: k.miners,
    queryFn: async () => (await apiFetch<{ data: AdminMinerRow[] }>('/api/admin/miners')).data,
    retry: false,
  });

export const useAdminPayouts = () =>
  useQuery({
    queryKey: k.payouts,
    queryFn: async () => (await apiFetch<{ data: AdminPayouts }>('/api/admin/payouts')).data,
    retry: false,
  });

export const useAdminPayoutBatch = (id: string | null) =>
  useQuery({
    queryKey: k.payoutBatch(id ?? ''),
    queryFn: async () =>
      (await apiFetch<{ data: AdminPayoutBatch }>(`/api/admin/payouts/${id ?? ''}`)).data,
    enabled: id !== null,
    retry: false,
  });

export const useAdminAccounts = (q: string) =>
  useInfiniteQuery({
    queryKey: k.accounts(q),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams();
      if (q) p.set('q', q);
      if (pageParam) p.set('cursor', pageParam);
      const qs = p.toString();
      return apiFetch<{ data: AdminAccountRow[]; nextCursor: string | null }>(
        `/api/admin/accounts${qs ? `?${qs}` : ''}`,
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });

export const useAdminAccount = (id: string) =>
  useQuery({
    queryKey: k.account(id),
    queryFn: async () =>
      (await apiFetch<{ data: AdminAccountDetail }>(`/api/admin/accounts/${id}`)).data,
    retry: false,
  });

export const useAdminAudit = () =>
  useInfiniteQuery({
    queryKey: k.audit,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      apiFetch<{ data: AdminAuditRow[]; nextCursor: string | null }>(
        `/api/admin/audit${pageParam ? `?cursor=${pageParam}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });

/** One mutation hook for every admin write; refreshes all admin data afterwards. */
export function useAdminMutation<TVars>(
  fn: (vars: TVars) => { method: string; path: string; body?: unknown },
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: TVars) => {
      const r = fn(vars);
      return send<unknown>(r.method, r.path, r.body);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
}

/** GET /api/admin/listing-fee/refunds (M19). */
export interface AdminFeeRefund {
  id: string;
  reason: 'never_live' | 'delisted';
  status: 'due' | 'sent';
  wei: string;
  eth: string;
  toAddress: string;
  txHash: string | null;
  createdAt: string;
  sentAt: string | null;
  payment: { txHash: string; eth: string | null };
  miner: { id: string; displayName: string };
}

export const useAdminFeeRefunds = (status: 'due' | 'sent') =>
  useQuery({
    queryKey: ['admin', 'listing-fee-refunds', status] as const,
    queryFn: async () =>
      await apiFetch<{ data: AdminFeeRefund[]; chainId: number }>(
        `/api/admin/listing-fee/refunds?status=${status}`,
      ),
    retry: false,
  });
