'use client';

import { Loader2Icon, ShieldAlertIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

/** Renders loading / access errors for admin pages, or the page once data is there. */
export function AdminGate({
  error,
  pending,
  children,
}: {
  error: Error | null;
  pending: boolean;
  children: ReactNode;
}) {
  if (error instanceof ApiError && error.code === 'admin_mfa_required') {
    return (
      <Card className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <ShieldAlertIcon className="size-6 text-warning" />
        <p className="font-medium">Two-factor authentication required</p>
        <p className="max-w-md text-sm text-muted-foreground">
          The admin console needs a session that passed a 2FA challenge. Turn on 2FA, then sign out
          and back in.
        </p>
        <Button asChild variant="outline" size="sm">
          <Link href="/dashboard/settings/security">Security settings</Link>
        </Button>
      </Card>
    );
  }
  if (error instanceof ApiError && error.code === 'admin_required') {
    return <FormAlert>This area is for Erica CFO Labs administrators.</FormAlert>;
  }
  if (error) return <FormAlert>{error.message}</FormAlert>;
  if (pending) {
    return (
      <div className="flex justify-center py-16 text-muted-foreground">
        <Loader2Icon className="size-5 animate-spin" aria-label="Loading" />
      </div>
    );
  }
  return <>{children}</>;
}

export function Th({ children, right }: { children?: ReactNode; right?: boolean }) {
  return (
    <th className={cn('px-4 py-2.5 font-medium whitespace-nowrap', right && 'text-right')}>
      {children}
    </th>
  );
}

export function Td({
  children,
  right,
  mono,
  muted,
  className,
}: {
  children?: ReactNode;
  right?: boolean;
  mono?: boolean;
  muted?: boolean;
  className?: string;
}) {
  return (
    <td
      className={cn(
        'px-4 py-2.5 align-top',
        right && 'text-right',
        mono && 'font-mono text-xs',
        muted && 'text-muted-foreground',
        className,
      )}
    >
      {children}
    </td>
  );
}

export function DataTable({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b border-white/8">{head}</tr>
          </thead>
          <tbody className="[&>tr]:border-b [&>tr]:border-white/[0.04] [&>tr:last-child]:border-0">
            {children}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export const selectClass =
  'h-9 rounded-md border border-input bg-white/[0.03] px-2 text-sm focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:outline-none';
