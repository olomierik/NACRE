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

/** What the Nacre agent on an endpoint's GPU box last reported (apps/agent). */
export interface AgentStatus {
  connected: boolean;
  tokenPrefix: string | null;
  version: string | null;
  gpus: { name: string; memoryMiB: number; computeCap: string }[];
  vllmHealthy: boolean;
  node: { height: number; headers: number; synced: boolean; peers: number } | null;
  pool: boolean;
  connectedAt: string | null;
  lastSeenAt: string | null;
}

/** GPU marketplace listing (M18). Prices are USD per 1M tokens, as decimal strings. */
export interface EndpointListing {
  id: string;
  status: 'listed' | 'delisted';
  priceIn: string;
  priceOut: string;
  /** What the owner keeps per 1M tokens after the network fee and commission. */
  earnIn: string;
  earnOut: string;
  listedAt: string;
  delistedAt: string | null;
  /** Listing fee (M19): routes until then while the fee is on. */
  paidThrough: string | null;
}

/** GET /api/miner/endpoints/:id/listing/fee (M19). Amounts in ETH are exact decimal strings. */
export interface FeeQuote {
  id: string;
  feeUsd: string;
  usdPerEth: string;
  wei: string;
  eth: string;
  payTo: string;
  chainId: number;
  expiresAt: string;
  createdAt: string;
}

export interface ListingFeeState {
  enabled: boolean;
  feeUsd: string;
  periodDays: number;
  chainId: number;
  payTo: string | null;
  paidThrough: string | null;
  openQuote: FeeQuote | null;
  payments: Array<{
    id: string;
    txHash: string;
    status: 'pending' | 'confirmed' | 'rejected';
    rejectReason: string | null;
    eth: string | null;
    periodStart: string | null;
    periodEnd: string | null;
    createdAt: string;
    refund: {
      reason: 'never_live' | 'delisted';
      eth: string;
      status: 'due' | 'sent';
      txHash: string | null;
    } | null;
  }>;
}

export interface MinerEndpoint {
  id: string;
  listing: EndpointListing | null;
  name: string;
  /** `agent`: reached through the Nacre agent's outbound connection; no public URL. */
  connection: 'https' | 'agent';
  url: string | null;
  agent: AgentStatus | null;
  /** listPrice*: USD per 1M tokens; a listing's price may not exceed them. */
  model: { slug: string; servedAs: string; listPriceIn: string; listPriceOut: string } | null;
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

/** Status of a block the Nacre mining pool found (apps/api/src/modules/pool/routes.ts). */
export type PoolBlockStatus = 'accepted' | 'mature' | 'orphaned';

/** GET /api/miner/pool: the signed-in miner's pool workers and coinbase payouts. */
export interface MinerPool {
  enabled: boolean;
  stratumUrl: string | null;
  feeBps: number;
  /** The miner's payout address; the pool pays whatever address mines, so this is the filter. */
  address: string | null;
  workers: Array<{ worker: string; shares1h: number; shares24h: number; lastShareAt: string }>;
  /** Amounts are decimal PRL strings. */
  payouts: Array<{
    height: number;
    hash: string;
    amount: string;
    status: PoolBlockStatus;
    foundAt: string;
  }>;
  totals: { mature: string; maturing: string } | null;
}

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

/**
 * Returned once, kept only in component state: the endpoint key and miner launch command
 * (HTTPS endpoints), or the agent token and installer command (agent endpoints).
 */
export type EndpointSecret =
  | { kind: 'key'; apiKey: string; command: string }
  | { kind: 'agent'; agentToken: string; command: string };

const k = {
  miner: ['miner'] as const,
  models: ['miner', 'models'] as const,
  earnings: ['miner', 'earnings'] as const,
  payouts: ['miner', 'payouts'] as const,
  pool: ['miner', 'pool'] as const,
  checks: (id: string) => ['miner', 'checks', id] as const,
  fee: (id: string) => ['miner', 'fee', id] as const,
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
    // Agent endpoints report live connection state: poll fast while a box is setting up
    // (connecting, loading the model, automatic checks), slower once it is serving.
    refetchInterval: (q) => {
      const agents = (q.state.data?.endpoints ?? []).filter(
        (e) => e.connection === 'agent' && e.status !== 'suspended',
      );
      if (agents.some((e) => !e.agent?.connected || !e.onboarded)) return 10_000;
      return agents.length > 0 ? 30_000 : false;
    },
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

export const useMinerPool = (enabled: boolean) =>
  useQuery({
    queryKey: k.pool,
    queryFn: async () => (await apiFetch<{ data: MinerPool }>('/api/miner/pool')).data,
    enabled,
    retry: false,
    refetchInterval: 60_000,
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

export type AddEndpointVars =
  | { connection: 'agent'; modelSlug: string }
  | { connection: 'https'; url: string; modelSlug: string };

export const useAddEndpoint = () =>
  useMinerMutation(async (v: AddEndpointVars): Promise<EndpointSecret> => {
    const r = await apiFetch<{ apiKey?: string; agentToken?: string; command: string }>(
      '/api/miner/endpoints',
      json('POST', v),
    );
    return r.agentToken
      ? { kind: 'agent', agentToken: r.agentToken, command: r.command }
      : { kind: 'key', apiKey: r.apiKey ?? '', command: r.command };
  });

export const useRotateEndpointKey = () =>
  useMinerMutation(async (id: string): Promise<EndpointSecret> => {
    const r = await apiFetch<{ apiKey: string; command: string }>(
      `/api/miner/endpoints/${id}/rotate-key`,
      json('POST'),
    );
    return { kind: 'key', ...r };
  });

export const useRotateAgentToken = () =>
  useMinerMutation(async (id: string): Promise<EndpointSecret> => {
    const r = await apiFetch<{ agentToken: string; command: string }>(
      `/api/miner/endpoints/${id}/rotate-agent-token`,
      json('POST'),
    );
    return { kind: 'agent', ...r };
  });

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

export const useSetListing = () =>
  useMinerMutation((v: { id: string; priceIn: string; priceOut: string }) =>
    apiFetch<{ listing: EndpointListing | null }>(
      `/api/miner/endpoints/${v.id}/listing`,
      json('PUT', { priceIn: v.priceIn, priceOut: v.priceOut }),
    ),
  );

export const useListingFee = (endpointId: string, enabled: boolean) =>
  useQuery({
    queryKey: k.fee(endpointId),
    queryFn: async () =>
      (await apiFetch<{ data: ListingFeeState }>(`/api/miner/endpoints/${endpointId}/listing/fee`))
        .data,
    enabled,
    retry: false,
    // A pending payment settles within ~20 minutes; check now and then.
    refetchInterval: (q) =>
      q.state.data?.payments.some((p) => p.status === 'pending') ? 60_000 : false,
  });

export const useFeeQuote = () =>
  useMinerMutation((endpointId: string) =>
    apiFetch<{ quote: FeeQuote }>(
      `/api/miner/endpoints/${endpointId}/listing/fee-quote`,
      json('POST'),
    ),
  );

export const useSubmitFeePayment = () =>
  useMinerMutation((v: { quoteId: string; txHash: string }) =>
    apiFetch<{ payment: { id: string; status: string } }>(
      `/api/miner/listing-fee-quotes/${v.quoteId}/payment`,
      json('POST', { txHash: v.txHash }),
    ),
  );

export const useDelist = () =>
  useMinerMutation((id: string) =>
    apiFetch<{ delisted: boolean }>(`/api/miner/endpoints/${id}/listing`, json('DELETE')),
  );

export const STEP_LABELS: Record<StepName, string> = {
  health: 'Server is up',
  auth_required: 'Requests need your endpoint key',
  models: 'Serves exactly the declared model',
  suite: 'Answers the known-answer prompts',
};

/** Agent endpoints have no public port, so the key check becomes a private-connection check. */
export function stepLabel(step: StepName, connection: MinerEndpoint['connection']): string {
  return connection === 'agent' && step === 'auth_required'
    ? 'Only reachable through Erica CFO Labs'
    : STEP_LABELS[step];
}
