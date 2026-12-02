'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './api';
import type { ApiKeyDto, Me } from './types';

export const queryKeys = {
  me: ['me'] as const,
  keys: ['keys'] as const,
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
