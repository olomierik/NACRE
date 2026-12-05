'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiFetch, publicFetch } from './api';
import type {
  ApiKeyDto,
  BillingSummary,
  Catalog,
  RequestLogEntry,
  RequestLogFilters,
  UsageRange,
  UsageSummary,
  LedgerEntryDto,
  Me,
  ProviderDto,
  ProviderKeyDto,
  RoutingSettings,
} from './types';

export const queryKeys = {
  me: ['me'] as const,
  keys: ['keys'] as const,
  providers: ['providers'] as const,
  providerKeys: ['provider-keys'] as const,
  routing: ['routing-settings'] as const,
  billing: ['billing-summary'] as const,
  ledger: ['billing-ledger'] as const,
  catalog: ['catalog'] as const,
  usage: (range: UsageRange) => ['usage', range] as const,
  requests: (f: RequestLogFilters) => ['usage-requests', f] as const,
};

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: () => apiFetch<Me>('/api/me'),
    retry: false,
    // A guest's "signed out" result must not refetch each time a page mounts this hook:
    // that resets the query to pending, the layout shows its spinner and unmounts the page,
    // and the cycle repeats. Sign-in and sign-out reset the cache instead (providers.tsx).
    retryOnMount: false,
  });
}

/**
 * Who is looking at the app. Visitors who are not signed in (`guest`) can open every page;
 * pages that need an account show a sign-in prompt instead of their data. A signed-in user
 * who still owes a 2FA challenge gets a 403 (`mfa_required`), not a 401, so is not a guest.
 */
export function useViewer() {
  const me = useMe();
  const guest = me.error instanceof ApiError && me.error.status === 401;
  return { me, guest, loading: me.isPending, signedIn: me.data !== undefined };
}

export function useApiKeys() {
  return useQuery({
    queryKey: queryKeys.keys,
    queryFn: async () => (await apiFetch<{ data: ApiKeyDto[] }>('/api/keys')).data,
  });
}

export function useCreateApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiFetch<{ data: ApiKeyDto; secret: string }>('/api/keys', {
        method: 'POST',
        body: JSON.stringify({ name }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.keys }),
  });
}

export function useRevokeApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ data: ApiKeyDto }>(`/api/keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.keys }),
  });
}

export function useProviders() {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: async () => (await apiFetch<{ data: ProviderDto[] }>('/api/providers')).data,
  });
}

export function useProviderKeys() {
  return useQuery({
    queryKey: queryKeys.providerKeys,
    queryFn: async () => (await apiFetch<{ data: ProviderKeyDto[] }>('/api/provider-keys')).data,
  });
}

export function useSaveProviderKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, apiKey }: { slug: string; apiKey: string }) =>
      apiFetch<{ data: ProviderKeyDto }>(`/api/provider-keys/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        body: JSON.stringify({ apiKey }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.providerKeys }),
  });
}

export function useTestProviderKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) =>
      apiFetch<{ data: ProviderKeyDto }>(`/api/provider-keys/${encodeURIComponent(slug)}/test`, {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.providerKeys }),
  });
}

export function useDeleteProviderKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) =>
      apiFetch<{ deleted: boolean }>(`/api/provider-keys/${encodeURIComponent(slug)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.providerKeys }),
  });
}

export function useRoutingSettings() {
  return useQuery({
    queryKey: queryKeys.routing,
    queryFn: async () => (await apiFetch<{ data: RoutingSettings }>('/api/settings/routing')).data,
  });
}

export function useUpdateRoutingSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Omit<RoutingSettings, 'plan'>>) =>
      apiFetch<{ data: RoutingSettings }>('/api/settings/routing', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: (r) => {
      qc.setQueryData(queryKeys.routing, r.data);
    },
  });
}

export function useBillingSummary() {
  return useQuery({
    queryKey: queryKeys.billing,
    queryFn: async () => (await apiFetch<{ data: BillingSummary }>('/api/billing/summary')).data,
  });
}

export function useLedger() {
  return useInfiniteQuery({
    queryKey: queryKeys.ledger,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      apiFetch<{ data: LedgerEntryDto[]; nextCursor: string | null }>(
        `/api/billing/ledger${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Each of these returns a Stripe-hosted URL; the caller redirects the browser to it. */
export function useStartTopUp() {
  return useMutation({
    mutationFn: (amountCents: number) =>
      apiFetch<{ url: string }>('/api/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ amountCents }),
      }),
  });
}

export function useStartSubscription() {
  return useMutation({
    mutationFn: (plan: 'pro' | 'team') =>
      apiFetch<{ url: string }>('/api/billing/subscription', {
        method: 'POST',
        body: JSON.stringify({ plan }),
      }),
  });
}

export function useOpenBillingPortal() {
  return useMutation({
    mutationFn: () => apiFetch<{ url: string }>('/api/billing/portal', { method: 'POST' }),
  });
}

/** The model catalogue: the account's view when signed in, list prices for guests. */
export function useCatalog() {
  const { guest, signedIn } = useViewer();
  return useQuery({
    queryKey: [...queryKeys.catalog, guest ? 'public' : 'account'],
    queryFn: () =>
      guest ? publicFetch<Catalog>('/api/catalog/public') : apiFetch<Catalog>('/api/catalog'),
    enabled: guest || signedIn,
  });
}

export function useUsage(range: UsageRange) {
  return useQuery({
    queryKey: queryKeys.usage(range),
    queryFn: async () => (await apiFetch<{ data: UsageSummary }>(`/api/usage?range=${range}`)).data,
    placeholderData: (prev) => prev,
  });
}

export function useRequestLog(filters: RequestLogFilters) {
  return useInfiniteQuery({
    queryKey: queryKeys.requests(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(filters) as [string, string | undefined][]) {
        if (v) params.set(k, v);
      }
      if (pageParam) params.set('cursor', pageParam);
      const qs = params.toString();
      return apiFetch<{ data: RequestLogEntry[]; nextCursor: string | null }>(
        `/api/usage/requests${qs ? `?${qs}` : ''}`,
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}
