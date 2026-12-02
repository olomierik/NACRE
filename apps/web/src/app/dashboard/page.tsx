'use client';

import { ArrowRightIcon, CheckCircle2Icon, CircleIcon } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/dashboard/page-header';
import { CodeWindow } from '@/components/marketing/code-window';
import { quickstartSnippets } from '@/components/marketing/snippets';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { publicEnv } from '@/env';
import { useApiKeys, useMe, useProviderKeys } from '@/lib/queries';

export default function OverviewPage() {
  const me = useMe();
  const keys = useApiKeys();
  const providerKeys = useProviderKeys();
  const hasProviderKey = (providerKeys.data ?? []).some((k) => k.status === 'valid');
  const hasKey = (keys.data ?? []).some((k) => !k.revokedAt);
  const mfaOn = me.data?.mfa.enrolled ?? false;

  const steps = [
    { done: true, label: 'Create your account and confirm your email' },
    {
      done: mfaOn,
      label: 'Turn on two-factor authentication',
      href: '/dashboard/settings/security',
    },
    { done: hasKey, label: 'Create an API key', href: '/dashboard/keys' },
    {
      done: hasProviderKey,
      label: 'Optional: connect your own provider keys',
      href: '/dashboard/provider-keys',
    },
    { done: false, label: 'Add credits', soon: true },
  ];

  return (
    <>
      <PageHeader title="Overview" description={`Signed in as ${me.data?.user.email ?? ''}`} />

      <div className="grid gap-4 md:grid-cols-3">
        {[
          ['Credit balance', 'Billing arrives soon'],
          ['Spend · last 30 days', 'Usage analytics arrive soon'],
          ['Requests · today', 'Usage analytics arrive soon'],
        ].map(([label, note]) => (
          <Card key={label}>
            <CardContent>
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="mt-2 font-mono text-2xl text-muted-foreground/50">—</p>
              <p className="mt-1 text-xs text-muted-foreground/70">{note}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1.2fr] [&>*]:min-w-0">
        <Card>
          <CardContent>
            <h2 className="font-semibold tracking-tight">Get set up</h2>
            <ul className="mt-5 space-y-3">
              {steps.map((s) => (
                <li key={s.label} className="flex items-center gap-3 text-sm">
                  {s.done ? (
                    <CheckCircle2Icon className="size-4 text-success" aria-label="Done" />
                  ) : (
                    <CircleIcon className="size-4 text-muted-foreground/50" aria-label="To do" />
                  )}
                  {s.href && !s.done ? (
                    <Link href={s.href} className="flex-1 hover:underline">
                      {s.label}
                    </Link>
                  ) : (
                    <span className={`flex-1 ${s.done ? 'text-muted-foreground' : ''}`}>
                      {s.label}
                    </span>
                  )}
                  {s.soon && <Badge variant="soon">Soon</Badge>}
                </li>
              ))}
            </ul>
            {!hasKey && (
              <Button asChild className="mt-6" variant="nacre">
                <Link href="/dashboard/keys">
                  Create your first key <ArrowRightIcon />
                </Link>
              </Button>
            )}
          </CardContent>
        </Card>
        <div>
          <h2 className="mb-3 font-semibold tracking-tight">Quick start</h2>
          <CodeWindow snippets={quickstartSnippets(publicEnv.NEXT_PUBLIC_API_URL)} />
          <p className="mt-2 text-xs text-muted-foreground">
            The inference endpoint goes live with the next milestone.
          </p>
        </div>
      </div>
    </>
  );
}
