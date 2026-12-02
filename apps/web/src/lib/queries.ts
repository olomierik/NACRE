'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './api';
import type { ApiKeyDto, Me, ProviderDto, ProviderKeyDto, RoutingSettings } from './types';

export const queryKeys = {
  me: ['me'] as const,
  keys: ['keys'] as const,
  providers: ['providers'] as const,
  providerKeys: ['provider-keys'] as const,
  routing: ['routing-settings'] as const,
};

export function useMe() {
  return useQuery({ queryKey: queryKeys.me, queryFn: () => apiFetch<Me>('/api/me'), retry: false });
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
