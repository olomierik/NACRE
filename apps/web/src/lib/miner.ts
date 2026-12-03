'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './api';

/** Shapes returned by apps/api/src/modules/miners/routes.ts. */
export type EndpointStatus = 'active' | 'paused' | 'suspended';

export interface MinerProfile {
  id: string;
  displayName: string;
  payoutAddress: string | null;
  payoutAsset: 'PRL' | 'USDT';
  status: 'active' | 'suspended';
  createdAt: string;
}

export interface MinerEndpoint {
  id: string;
  name: string;
  url: string;
  model: { slug: string; servedAs: string } | null;
  status: EndpointStatus;
  onboarded: boolean;
  onboardedAt: string | null;
  trustScore: number;
  keyLast4: string | null;
  health: { consecutiveFailures: number; lastCheckedAt: string | null };
  lastSpotCheckAt: string | null;
  createdAt: string;
}

export interface MinableModel {
  slug: string;
  displayName: string;
  servedAs: string;
  contextLength: number;
}

export type StepName = 'health' | 'auth_required' | 'models' | 'suite';

export interface OnboardingStep {
  step: StepName;
  ok: boolean;
  message: string;
  latencyMs?: number;
  answers?: { id: string; ok: boolean; latencyMs?: number }[];
}

export interface MinerCheckRow {
  id: string;
  kind: 'onboarding' | 'health' | 'spot';
  passed: boolean;
  detail: unknown;
  latencyMs: number | null;
  createdAt: string;
}

export interface MinerEarnings {
  /** Integer micro-dollars, as strings. */
  allTimeMicros: string;
  last30d: {
    earnedMicros: string;
    requests: number;
    errors: number;
    inputTokens: string;
    outputTokens: string;
  };
  daily: { date: string; earnedMicros: string }[];
  endpoints: {
    id: string;
    requests: number;
    errors: number;
    inputTokens: string;
    outputTokens: string;
    earnedMicros: string;
  }[];
}

export type PayoutStatus =
  'pending' | 'approved' | 'broadcast' | 'confirmed' | 'failed' | 'excluded';

export interface MinerPayouts {
  /** Integer micro-dollars, as strings. */
  unpaidMicros: string;
  minPayoutMicros: string;
  nextBatchAt: string;
  /** Payouts wait until then after a payout address change. */
  holdUntil: string | null;
  hasAddress: boolean;
  payouts: {
    id: string;
    createdAt: string;
    amountMicros: string;
    /** PRL grains, set when the batch is approved. */
    amountGrains: string | null;
    usdMicrosPerPrl: string | null;
    address: string;
    status: PayoutStatus;
    txid: string | null;
    confirmedAt: string | null;
  }[];
}

/** The endpoint key and launch command: returned once, kept only in component state. */
export interface EndpointSecret {
  apiKey: string;
  command: string;
}

const k = {
  miner: ['miner'] as const,
  models: ['miner', 'models'] as const,
  earnings: ['miner', 'earnings'] as const,
  payouts: ['miner', 'payouts'] as const,
  checks: (id: string) => ['miner', 'checks', id] as const,
};

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export const useMiner = () =>
  useQuery({
    queryKey: k.miner,
    queryFn: () =>
      apiFetch<{ miner: MinerProfile | null; endpoints: MinerEndpoint[] }>('/api/miner'),
    retry: false,
  });

export const useMinerEarnings = (enabled: boolean) =>
  useQuery({
    queryKey: k.earnings,
    queryFn: async () => (await apiFetch<{ data: MinerEarnings }>('/api/miner/earnings')).data,
    enabled,
    retry: false,
  });

export const useMinerPayouts = (enabled: boolean) =>
  useQuery({
    queryKey: k.payouts,
    queryFn: async () => (await apiFetch<{ data: MinerPayouts }>('/api/miner/payouts')).data,
    enabled,
    retry: false,
  });

export const useMinableModels = (enabled: boolean) =>
  useQuery({
    queryKey: k.models,
    queryFn: async () => (await apiFetch<{ data: MinableModel[] }>('/api/miner/models')).data,
    enabled,
    retry: false,
  });

export const useEndpointChecks = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: k.checks(id),
    queryFn: async () =>
      (await apiFetch<{ data: MinerCheckRow[] }>(`/api/miner/endpoints/${id}/checks`)).data,
    enabled,
    retry: false,
  });

function useMinerMutation<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => qc.invalidateQueries({ queryKey: k.miner }),
  });
}

export const useRegisterMiner = () =>
  useMinerMutation((v: { displayName: string; payoutAddress: string | null }) =>
    apiFetch<{ miner: MinerProfile }>('/api/miner', json('POST', v)),
  );

export const useUpdateMiner = () =>
  useMinerMutation((v: { displayName?: string; payoutAddress?: string | null }) =>
    apiFetch<{ miner: MinerProfile }>('/api/miner', json('PATCH', v)),
  );

export const useAddEndpoint = () =>
  useMinerMutation((v: { url: string; modelSlug: string }) =>
    apiFetch<EndpointSecret & { endpoint: MinerEndpoint | null }>(
      '/api/miner/endpoints',
      json('POST', v),
    ),
  );

export const useRotateEndpointKey = () =>
  useMinerMutation((id: string) =>
    apiFetch<EndpointSecret>(`/api/miner/endpoints/${id}/rotate-key`, json('POST')),
  );

export const useOnboardEndpoint = () =>
  useMinerMutation((id: string) =>
    apiFetch<{ passed: boolean; steps: OnboardingStep[]; endpoint: MinerEndpoint | null }>(
      `/api/miner/endpoints/${id}/onboard`,
      json('POST'),
    ),
  );

export const useDeleteEndpoint = () =>
  useMinerMutation((id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/miner/endpoints/${id}`, json('DELETE')),
  );

export const STEP_LABELS: Record<StepName, string> = {
  health: 'Server is up',
  auth_required: 'Requests need your endpoint key',
  models: 'Serves exactly the declared model',
  suite: 'Answers the known-answer prompts',
};
