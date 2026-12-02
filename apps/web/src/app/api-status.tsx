'use client';

import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

const healthSchema = z.object({ status: z.literal('ok') });

export function ApiStatus({ apiUrl }: { apiUrl: string }) {
  const { data, isPending, isError } = useQuery({
    queryKey: ['api-health'],
    queryFn: async () => {
      const res = await fetch(`${apiUrl}/health`);
      if (!res.ok) throw new Error(`API health returned ${res.status}`);
      return healthSchema.parse(await res.json());
    },
  });

  const label = isPending ? 'checking…' : isError ? 'unreachable' : data.status;
  const color = isPending ? 'bg-muted-foreground' : isError ? 'bg-destructive' : 'bg-emerald-500';

  return (
    <p className="flex items-center gap-2 text-sm" data-testid="api-status">
      <span className={`inline-block size-2 rounded-full ${color}`} aria-hidden />
      API: {label}
    </p>
  );
}
