'use client';

import { CheckCircle2Icon, Loader2Icon, XCircleIcon } from 'lucide-react';
import { useState } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatMicros } from '@/lib/money';
import {
  type EndpointSecret,
  type MinerCheckRow,
  type MinerEarnings,
  type MinerEndpoint,
  type OnboardingStep,
  STEP_LABELS,
  useDeleteEndpoint,
  useEndpointChecks,
  useOnboardEndpoint,
  useRotateEndpointKey,
} from '@/lib/miner';
import { SecretPanel } from './secret-panel';

const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmt = (iso: string | null) => (iso ? timeFmt.format(new Date(iso)) : '—');

export function EndpointStatusBadge({ ep }: { ep: MinerEndpoint }) {
  if (ep.status === 'suspended') return <Badge variant="destructive">Suspended</Badge>;
  if (ep.status === 'active') return <Badge variant="live">Active</Badge>;
  if (!ep.onboarded) return <Badge variant="soon">Needs checks</Badge>;
  return <Badge variant="soon">Paused · unreachable</Badge>;
}

function StepList({ steps }: { steps: OnboardingStep[] }) {
  return (
    <ul className="grid gap-2" aria-label="Check results">
      {steps.map((s) => (
        <li key={s.step} className="flex gap-2.5 text-sm">
          {s.ok ? (
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Passed" />
          ) : (
            <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Failed" />
          )}
          <div>
            <span className="font-medium">{STEP_LABELS[s.step]}</span>
            <span className="text-muted-foreground"> — {s.message}</span>
            {s.answers && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {s.answers.map((a) => (
                  <Badge key={a.id} variant={a.ok ? 'live' : 'destructive'}>
                    {a.id}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function checkSummary(c: MinerCheckRow): string {
  const d = c.detail;
  if (d && typeof d === 'object') {
    const o = d as Record<string, unknown>;
    if (typeof o.message === 'string') return o.message;
    if (Array.isArray(o.steps)) {
      const failed = (o.steps as OnboardingStep[]).find((s) => !s.ok);
      return failed ? `${STEP_LABELS[failed.step]}: ${failed.message}` : 'All steps passed';
    }
  }
  return c.passed ? 'Passed' : 'Failed';
}

function CheckHistory({ id }: { id: string }) {
  const checks = useEndpointChecks(id, true);
  if (checks.error) return <FormAlert>{checks.error.message}</FormAlert>;
  if (checks.isPending) {
    return <Loader2Icon className="mx-auto size-4 animate-spin" aria-label="Loading checks" />;
  }
  if (checks.data.length === 0) {
    return <p className="text-sm text-muted-foreground">No checks recorded yet.</p>;
  }
  return (
    <ul className="grid gap-1.5 text-sm">
      {checks.data.map((c) => (
        <li key={c.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className="w-36 shrink-0 text-xs text-muted-foreground">{fmt(c.createdAt)}</span>
          <Badge variant={c.passed ? 'live' : 'destructive'}>{c.kind}</Badge>
          <span className="min-w-0 flex-1 text-muted-foreground">{checkSummary(c)}</span>
          {c.latencyMs !== null && (
            <span className="font-mono text-xs text-muted-foreground">{c.latencyMs} ms</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function RotateKeyDialog({ ep }: { ep: MinerEndpoint }) {
  const rotate = useRotateEndpointKey();
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<EndpointSecret | null>(null);
  function close(o: boolean) {
    setOpen(o);
    if (!o) {
      setSecret(null);
      rotate.reset();
    }
  }
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={ep.status === 'suspended'}
        onClick={() => {
          setOpen(true);
        }}
      >
        Rotate key
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent
          className="sm:max-w-2xl"
          showClose={!secret}
          onInteractOutside={(e) => {
            if (secret) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{secret ? 'New endpoint key' : 'Rotate the endpoint key?'}</DialogTitle>
            <DialogDescription>
              {secret
                ? 'Restart your miner with the new key, then run the checks again.'
                : 'The old key stops working now. The endpoint is paused until you restart your miner with the new key and its checks pass.'}
            </DialogDescription>
          </DialogHeader>
          {rotate.error && <FormAlert>{rotate.error.message}</FormAlert>}
          {secret && <SecretPanel secret={secret} />}
          <DialogFooter>
            {secret ? (
              <DialogClose asChild>
                <Button>I’ve saved the key</Button>
              </DialogClose>
            ) : (
              <>
                <DialogClose asChild>
                  <Button variant="ghost">Cancel</Button>
                </DialogClose>
                <Button
                  variant="destructive"
                  disabled={rotate.isPending}
                  onClick={() => {
                    rotate.mutate(ep.id, {
                      onSuccess: (r) => {
                        setSecret(r);
                      },
                    });
                  }}
                >
                  {rotate.isPending && <Loader2Icon className="animate-spin" />} Rotate key
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RemoveDialog({ ep }: { ep: MinerEndpoint }) {
  const remove = useDeleteEndpoint();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-muted-foreground hover:text-destructive"
        disabled={ep.status === 'suspended'}
        onClick={() => {
          setOpen(true);
        }}
      >
        Remove
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove this endpoint?</DialogTitle>
            <DialogDescription>
              Nacre stops checking <code className="font-mono">{ep.url}</code> and forgets its key.
              Endpoints that have served traffic are kept for records.
            </DialogDescription>
          </DialogHeader>
          {remove.error && <FormAlert>{remove.error.message}</FormAlert>}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                remove.mutate(ep.id, {
                  onSuccess: () => {
                    setOpen(false);
                  },
                });
              }}
            >
              {remove.isPending && <Loader2Icon className="animate-spin" />} Remove endpoint
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function EndpointCard({
  ep,
  stats,
}: {
  ep: MinerEndpoint;
  stats?: MinerEarnings['endpoints'][number] | undefined;
}) {
  const onboard = useOnboardEndpoint();
  const [showHistory, setShowHistory] = useState(false);
  const trust = Math.round(ep.trustScore * 100);

  return (
    <Card className="p-5" data-testid="miner-endpoint">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{ep.model?.slug ?? 'No model'}</p>
            <EndpointStatusBadge ep={ep} />
          </div>
          <p className="mt-1 font-mono text-xs break-all text-muted-foreground">{ep.url}</p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={onboard.isPending || ep.status === 'suspended'}
            onClick={() => {
              onboard.mutate(ep.id);
            }}
          >
            {onboard.isPending && <Loader2Icon className="animate-spin" />} Run checks
          </Button>
          <RotateKeyDialog ep={ep} />
          <RemoveDialog ep={ep} />
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <dt className="text-xs text-muted-foreground">Serves as</dt>
          <dd className="font-mono text-xs break-all">{ep.model?.servedAs ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Trust</dt>
          <dd className="font-mono">{trust}%</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Last health check</dt>
          <dd>
            {fmt(ep.health.lastCheckedAt)}
            {ep.health.consecutiveFailures > 0 && (
              <span className="ml-1.5 text-xs text-warning">
                {ep.health.consecutiveFailures} failed
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Requests · 30d</dt>
          <dd className="font-mono">{(stats?.requests ?? 0).toLocaleString()}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Earned · 30d</dt>
          <dd className="font-mono">{formatMicros(stats?.earnedMicros ?? '0')}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Key</dt>
          <dd className="font-mono text-xs">nmk_…{ep.keyLast4 ?? '????'}</dd>
        </div>
      </dl>

      {ep.status === 'suspended' && (
        <div className="mt-4">
          <FormAlert>
            This endpoint failed checks that a correct miner would pass, so it is suspended. Contact
            support if you think this is a mistake.
          </FormAlert>
        </div>
      )}

      {onboard.error && (
        <div className="mt-4">
          <FormAlert>{onboard.error.message}</FormAlert>
        </div>
      )}
      {onboard.data && (
        <div className="mt-4 grid gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
          <p className="text-sm font-medium">
            {onboard.data.passed
              ? 'All checks passed. The endpoint is active.'
              : 'Checks failed. Fix the first failing step and run them again.'}
          </p>
          <StepList steps={onboard.data.steps} />
        </div>
      )}

      <div className="mt-4 border-t border-white/[0.06] pt-3">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={showHistory}
          onClick={() => {
            setShowHistory((v) => !v);
          }}
        >
          {showHistory ? 'Hide check history' : 'Show check history'}
        </Button>
        {showHistory && (
          <div className="mt-2">
            <CheckHistory id={ep.id} />
          </div>
        )}
      </div>
    </Card>
  );
}
