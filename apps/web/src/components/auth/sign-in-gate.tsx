'use client';

import { CheckIcon, LockIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/** /login that comes back to `path` afterwards (login-form.tsx reads `next`). */
export const signInHref = (path: string) => `/login?next=${encodeURIComponent(path)}`;

function SignInButtons({ path }: { path: string }) {
  return (
    <>
      <Button asChild variant="nacre">
        <Link href={signInHref(path)}>Sign in</Link>
      </Button>
      <Button asChild variant="outline">
        <Link href="/signup">Create a free account</Link>
      </Button>
    </>
  );
}

/**
 * Shown in place of a page's data for visitors who are not signed in: what the feature
 * does, and why it needs an account.
 */
export function SignInCard({
  title,
  why,
  points,
  children,
}: {
  title: string;
  /** One sentence on why this part needs an account. */
  why: string;
  points: string[];
  children?: ReactNode;
}) {
  const path = usePathname();
  return (
    <Card className="max-w-2xl p-6">
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.04]">
          <LockIcon className="size-4 text-nacre-lilac" aria-hidden />
        </div>
        <div className="min-w-0">
          <h2 className="font-semibold">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{why}</p>
        </div>
      </div>
      <ul className="mt-5 space-y-2 text-sm">
        {points.map((p) => (
          <li key={p} className="flex gap-2">
            <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            <span>{p}</span>
          </li>
        ))}
      </ul>
      {children}
      <div className="mt-6 flex flex-wrap gap-2">
        <SignInButtons path={path} />
      </div>
    </Card>
  );
}

/** Asks a guest to sign in when they try an action that needs an account. */
export function SignInDialog({
  open,
  onOpenChange,
  title,
  description,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
}) {
  const path = usePathname();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <SignInButtons path={path} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
