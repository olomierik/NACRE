'use client';

import { Loader2 } from 'lucide-react';
import { useLinkStatus } from 'next/link';
import { cn } from '@/lib/utils';

/** Inside a <Link>: a spinner from the click until the new page shows. */
export function LinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return pending ? (
    <Loader2 className={cn('size-3.5 shrink-0 animate-spin', className)} aria-label="Loading" />
  ) : null;
}
