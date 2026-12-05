'use client';

import { CpuIcon, Loader2Icon, PlusIcon, ShieldAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { AddEndpointDialog } from '@/components/miner/add-endpoint-dialog';
import { EarningsPanel } from '@/components/miner/earnings-panel';
import { EndpointCard } from '@/components/miner/endpoint-card';
import { PayoutsPanel } from '@/components/miner/payouts-panel';
import { PoolPanel } from '@/components/miner/pool-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/lib/api';
import {
  type MinerProfile,
  useMiner,
  useMinerEarnings,
  useMinerPayouts,
  useMinerPool,
  useRegisterMiner,
  useUpdateMiner,
} from '@/lib/miner';
import { useMe } from '@/lib/queries';

function MfaNotice() {
  return (
    <Card className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <ShieldAlertIcon className="size-6 text-warning" />
      <p className="font-medium">Two-factor authentication required</p>
      <p className="max-w-md text-sm text-muted-foreground">
        Miners are paid out, so mining needs a session that passed a 2FA challenge. Turn on 2FA,
        then sign out and back in.
      </p>
      <Button asChild variant="outline" size="sm">
        <Link href="/dashboard/settings/security">Security settings</Link>
      </Button>
    </Card>
  );
}

const payoutHint = (
  <p className="text-xs text-muted-foreground">
    A PRL address from a wallet you control, such as a receive address from your{' '}
    <a href="/dashboard/wallet" className="underline">
      Erica CFO Labs wallet
    </a>
    . Payouts are weekly in PRL; after a change, they wait a short safety period before using the
    new address.
  </p>
);

function RegisterCard() {
  const register = useRegisterMiner();
  const [name, setName] = useState('');
  const [payout, setPayout] = useState('');

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    register.mutate({ displayName: name.trim(), payoutAddress: payout.trim() || null });
  }

  return (
    <Card className="max-w-xl p-6">
      <div className="mb-5 flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-full border border-white/10 bg-white/[0.04]">
          <CpuIcon className="size-5 text-nacre-lilac" aria-hidden />
        </div>
        <div>
          <h2 className="font-semibold">Become a miner</h2>
          <p className="text-sm text-muted-foreground">
            Run Pearl’s vLLM miner on your GPU and serve Erica CFO Labs’ inference traffic.
          </p>
        </div>
      </div>
      <form onSubmit={onSubmit} className="grid gap-4">
        {register.error && <FormAlert>{register.error.message}</FormAlert>}
        <div className="grid gap-1.5">
          <Label htmlFor="miner-name">Display name</Label>
          <Input
            id="miner-name"
            required
            maxLength={64}
            placeholder="My GPU rig"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="miner-payout">Payout address (optional)</Label>
          <Input
            id="miner-payout"
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            value={payout}
            onChange={(e) => {
              setPayout(e.target.value);
            }}
          />
          {payoutHint}
        </div>
        <div>
          <Button type="submit" variant="nacre" disabled={register.isPending || !name.trim()}>
            {register.isPending && <Loader2Icon className="animate-spin" />} Register as a miner
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ProfileCard({ miner }: { miner: MinerProfile }) {
  const update = useUpdateMiner();
  const [editing, setEditing] = useState(false);
  const [payout, setPayout] = useState(miner.payoutAddress ?? '');

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    update.mutate(
      { payoutAddress: payout.trim() || null },
      {
        onSuccess: () => {
          setEditing(false);
        },
      },
    );
  }

  return (
    <Card className="mb-6 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <p className="font-medium">{miner.displayName}</p>
            <Badge variant={miner.status === 'active' ? 'live' : 'destructive'}>
              {miner.status}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Payout address</p>
          <p className="font-mono text-xs break-all" data-testid="payout-address">
            {miner.payoutAddress ?? 'Not set'}
          </p>
        </div>
        {!editing && miner.status === 'active' && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setPayout(miner.payoutAddress ?? '');
              update.reset();
              setEditing(true);
            }}
          >
            Change payout address
          </Button>
        )}
      </div>
      {editing && (
        <form onSubmit={onSubmit} className="mt-4 grid gap-3">
          {update.error && <FormAlert>{update.error.message}</FormAlert>}
          <div className="grid gap-1.5">
            <Label htmlFor="payout-edit">New payout address</Label>
            <Input
              id="payout-edit"
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={payout}
              onChange={(e) => {
                setPayout(e.target.value);
              }}
            />
            {payoutHint}
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="nacre" disabled={update.isPending}>
              {update.isPending && <Loader2Icon className="animate-spin" />} Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {miner.status === 'suspended' && (
        <div className="mt-4">
          <FormAlert>This miner account is suspended. Contact support.</FormAlert>
        </div>
      )}
    </Card>
  );
}

export default function MinerPage() {
  const me = useMe();
  const miner = useMiner();
  const [adding, setAdding] = useState(false);
  // Mining writes need an aal2 session (`satisfied` is also true when 2FA isn't enrolled).
  const mfaMissing =
    me.data?.mfa.aal === 'aal1' ||
    (miner.error instanceof ApiError &&
      (miner.error.code === 'miner_mfa_required' || miner.error.code === 'mfa_required'));
  const profile = miner.data?.miner ?? null;
  const endpoints = miner.data?.endpoints ?? [];
  const earnings = useMinerEarnings(profile !== null && !mfaMissing);
  const payouts = useMinerPayouts(profile !== null && !mfaMissing);
  const pool = useMinerPool(profile !== null && !mfaMissing);
  const statsById = new Map((earnings.data?.endpoints ?? []).map((e) => [e.id, e]));

  return (
    <>
      <PageHeader
        title="Miner"
        description="Connect GPUs running Pearl’s vLLM miner, with the Erica CFO Labs agent or your own HTTPS endpoint. Erica CFO Labs checks each one before it gets traffic."
        action={
          profile?.status === 'active' && !mfaMissing ? (
            <Button
              variant="nacre"
              onClick={() => {
                setAdding(true);
              }}
            >
              <PlusIcon /> Add GPU
            </Button>
          ) : undefined
        }
      />
      <AddEndpointDialog
        open={adding}
        onOpenChange={setAdding}
        hasPayoutAddress={Boolean(profile?.payoutAddress)}
      />

      {mfaMissing ? (
        <MfaNotice />
      ) : miner.error ? (
        <FormAlert>{miner.error.message}</FormAlert>
      ) : miner.isPending || me.isPending ? (
        <div className="flex justify-center py-16 text-muted-foreground">
          <Loader2Icon className="size-5 animate-spin" aria-label="Loading" />
        </div>
      ) : !profile ? (
        <RegisterCard />
      ) : (
        <>
          <ProfileCard key={profile.payoutAddress ?? ''} miner={profile} />
          <EarningsPanel earnings={earnings.data} error={earnings.error} />
          <PayoutsPanel payouts={payouts.data} error={payouts.error} />
          <PoolPanel pool={pool.data} error={pool.error} />
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">Endpoints</h2>
            <p className="text-xs text-muted-foreground">
              Active endpoints get a share of each model’s traffic; higher trust gets more.
            </p>
          </div>
          {endpoints.length === 0 ? (
            <Card className="px-6 py-12 text-center text-sm text-muted-foreground">
              No endpoints yet. Press “Add GPU” and run the one-line installer on each GPU box.
            </Card>
          ) : (
            <div className="grid gap-4">
              {endpoints.map((ep) => (
                <EndpointCard key={ep.id} ep={ep} stats={statsById.get(ep.id)} />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
