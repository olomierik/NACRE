'use client';

import { startTransition, useActionState, useState } from 'react';
import type { WalletPlan, WalletRequest } from '@/actions/guarantees';
import type { ActionState } from '@/actions/state';
import { Button, FormMessage, Input, Label, Select, Textarea } from '@/components/ui';
import { walletError } from '@/lib/browser-wallet';
import { sendFromWallet } from '@/lib/wallet-send';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;
type PlanFn = (req: WalletRequest) => Promise<WalletPlan>;

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function ProviderForm({
  action,
  provider,
  locked,
}: {
  action: Action;
  provider: { name: string; ownerAddress: string; contactEmail: string | null } | null;
  /** The bond owner cannot change once a guarantee is registered. */
  locked: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="p-name" label="Public name">
          <Input id="p-name" name="name" required defaultValue={provider?.name ?? ''} />
        </Field>
        <Field
          id="p-owner"
          label="Bond owner wallet"
          hint={
            locked
              ? 'Fixed: a guarantee is registered.'
              : 'Registers guarantees and holds the bond.'
          }
        >
          <Input
            id="p-owner"
            name="ownerAddress"
            required
            readOnly={locked}
            placeholder="0x…"
            className="font-mono text-xs"
            defaultValue={provider?.ownerAddress ?? ''}
          />
        </Field>
        <Field id="p-email" label="Contact email (optional)" hint="For dispute notices.">
          <Input
            id="p-email"
            name="contactEmail"
            type="email"
            defaultValue={provider?.contactEmail ?? ''}
          />
        </Field>
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : provider ? 'Save profile' : 'Create provider profile'}
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function NewGuaranteeForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="g-name" label="Name">
          <Input id="g-name" name="name" required placeholder="Forecast API" />
        </Field>
        <Field id="g-url" label="Paid endpoint (https)">
          <Input
            id="g-url"
            name="endpointUrl"
            required
            placeholder="https://api.example.com/v1/forecast"
          />
        </Field>
        <Field id="g-method" label="Method">
          <Select id="g-method" name="method" defaultValue="GET">
            <option>GET</option>
            <option>POST</option>
          </Select>
        </Field>
        <Field
          id="g-health"
          label="Health URL (optional)"
          hint="Default: /bonded/health on the same host."
        >
          <Input
            id="g-health"
            name="healthUrl"
            placeholder="https://api.example.com/bonded/health"
          />
        </Field>
        <Field
          id="g-signer"
          label="Receipt signer (optional)"
          hint="Address of the SDK's signing key. Default: the bond owner."
        >
          <Input
            id="g-signer"
            name="signerAddress"
            placeholder="0x…"
            className="font-mono text-xs"
          />
        </Field>
        <Field id="g-epoch" label="Epoch length">
          <Select id="g-epoch" name="epochHours" defaultValue="1">
            {[1, 2, 3, 4, 6, 8, 12, 24].map((h) => (
              <option key={h} value={h}>
                {h} hour{h === 1 ? '' : 's'}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <p className="text-sm font-medium">The promise</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field id="g-up" label="Uptime %" hint="90 to 99.99. 99.9 allows 43 min a month.">
          <Input id="g-up" name="uptimePct" inputMode="decimal" defaultValue="99.9" required />
        </Field>
        <Field id="g-p95" label="p95 response (ms)">
          <Input id="g-p95" name="p95LatencyMs" inputMode="numeric" defaultValue="800" required />
        </Field>
        <Field id="g-err" label="Max errors %" hint="5xx and timeouts.">
          <Input id="g-err" name="maxErrorPct" inputMode="decimal" defaultValue="1" required />
        </Field>
        <Field id="g-schema" label="Max invalid format %">
          <Input
            id="g-schema"
            name="maxSchemaFailPct"
            inputMode="decimal"
            defaultValue="1"
            required
          />
        </Field>
      </div>

      <p className="text-sm font-medium">The money</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          id="g-k"
          label="Payout multiple (k)"
          hint="Buyers get k × what they spent in broken minutes."
        >
          <Input id="g-k" name="payoutMultiple" inputMode="numeric" defaultValue="10" required />
        </Field>
        <Field id="g-cap" label="Epoch cap (USDC)" hint="Most one epoch pays out in total.">
          <Input id="g-cap" name="epochCapUsd" inputMode="decimal" defaultValue="250" required />
        </Field>
        <Field
          id="g-min"
          label="Minimum bond (USDC)"
          hint="At least one epoch cap. Below it, no badge."
        >
          <Input id="g-min" name="minBondUsd" inputMode="decimal" defaultValue="1000" required />
        </Field>
      </div>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save draft'}
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

/** Prepares a step's transactions on the server, then sends them from the user's wallet. */
function useWalletStep(plan: PlanFn) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function run(req: WalletRequest): Promise<string[] | null> {
    setError(null);
    setOk(null);
    setBusy('Preparing…');
    try {
      const p = await plan(req);
      if (p.error || !p.transactions || p.chainId === undefined) {
        throw new Error(p.error ?? 'Nothing to send');
      }
      const { hashes } = await sendFromWallet('browser', p.chainId, p.transactions, setBusy);
      setOk(p.ok ?? 'Done. The dashboard picks up the change within a minute.');
      return hashes;
    } catch (e) {
      setError(walletError(e));
      return null;
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, ok, run };
}

function StepMessages({ error, ok }: { error: string | null; ok: string | null }) {
  return (
    <>
      {error ? <p className="text-sm text-critical">{error}</p> : null}
      {ok ? <p className="text-sm text-good">{ok}</p> : null}
    </>
  );
}

/** Register the draft on GuaranteeRegistry from the bond owner wallet, then link it here. */
export function RegisterStep({ plan, link }: { plan: PlanFn; link: Action }) {
  const step = useWalletStep(plan);
  const [state, linkAction, linking] = useActionState(link, {});
  const [manual, setManual] = useState('');

  async function register() {
    const hashes = await step.run({ kind: 'register' });
    const hash = hashes?.[0];
    if (!hash) return;
    const form = new FormData();
    form.set('txHash', hash);
    startTransition(() => {
      linkAction(form);
    });
  }

  return (
    <div className="space-y-3">
      <Button
        disabled={step.busy !== null || linking}
        onClick={() => {
          void register();
        }}
      >
        {step.busy ?? (linking ? 'Checking the registration…' : 'Register on Base with my wallet')}
      </Button>
      <StepMessages error={step.error} ok={null} />
      <FormMessage state={state} />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData();
          form.set('txHash', manual);
          startTransition(() => {
            linkAction(form);
          });
        }}
      >
        <Field id="link-hash" label="Registered another way? Paste the transaction hash">
          <Input
            id="link-hash"
            value={manual}
            onChange={(e) => {
              setManual(e.target.value);
            }}
            placeholder="0x…"
            className="w-[28rem] max-w-full font-mono text-xs"
          />
        </Field>
        <Button type="submit" variant="outline" disabled={linking || !manual}>
          Link
        </Button>
      </form>
    </div>
  );
}

export function DepositStep({ plan }: { plan: PlanFn }) {
  const step = useWalletStep(plan);
  const [amount, setAmount] = useState('1000');
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field id="bond-amount" label="Add to the bond (USDC)">
          <Input
            id="bond-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
            }}
            className="w-40"
          />
        </Field>
        <Button
          disabled={step.busy !== null}
          onClick={() => {
            void step.run({ kind: 'deposit', amountUsd: amount });
          }}
        >
          {step.busy ?? 'Approve and deposit'}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Two transactions: approve USDC, then BondVault.deposit. Withdrawals wait 14 days and stay
        frozen while claims on this guarantee are open.
      </p>
      <StepMessages error={step.error} ok={step.ok} />
    </div>
  );
}

export function MaintenanceStep({ plan }: { plan: PlanFn }) {
  const step = useWalletStep(plan);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field id="mw-start" label="Starts (your time)">
          <Input
            id="mw-start"
            type="datetime-local"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
            }}
          />
        </Field>
        <Field id="mw-end" label="Ends">
          <Input
            id="mw-end"
            type="datetime-local"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
            }}
          />
        </Field>
        <Button
          variant="outline"
          disabled={step.busy !== null || !start || !end}
          onClick={() => {
            void step.run({
              kind: 'maintenance',
              startsAt: new Date(start).toISOString(),
              endsAt: new Date(end).toISOString(),
            });
          }}
        >
          {step.busy ?? 'Announce on chain'}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        At least 24 hours ahead, at most 4 hours per 30 days. Minutes inside an announced window are
        not counted as down.
      </p>
      <StepMessages error={step.error} ok={step.ok} />
    </div>
  );
}

export function DisputeStep({ plan, epochs }: { plan: PlanFn; epochs: number[] }) {
  const step = useWalletStep(plan);
  const [epoch, setEpoch] = useState(epochs[0] ?? 0);
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  if (epochs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">No epoch is in its 24-hour dispute window.</p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="d-epoch" label="Epoch">
          <Select
            id="d-epoch"
            value={epoch}
            onChange={(e) => {
              setEpoch(Number(e.target.value));
            }}
          >
            {epochs.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="d-url" label="Evidence link (optional)">
          <Input
            id="d-url"
            value={evidenceUrl}
            onChange={(e) => {
              setEvidenceUrl(e.target.value);
            }}
            placeholder="https://…"
          />
        </Field>
      </div>
      <Field id="d-reason" label="Why the result is wrong">
        <Textarea
          id="d-reason"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
      </Field>
      <Field
        id="d-evidence"
        label="Evidence (logs, status page export)"
        hint="Hashed and the hash recorded on chain."
      >
        <Textarea
          id="d-evidence"
          value={evidence}
          onChange={(e) => {
            setEvidence(e.target.value);
          }}
          className="font-mono text-xs"
        />
      </Field>
      <Button
        variant="outline"
        disabled={step.busy !== null}
        onClick={() => {
          void step.run({ kind: 'dispute', epoch, reason, evidence, evidenceUrl });
        }}
      >
        {step.busy ?? 'Pay the $25 fee and dispute'}
      </Button>
      <p className="text-xs text-muted-foreground">
        Payouts for this epoch are held until the arbitrator decides, within 72 hours. Upheld: the
        fee comes back and no payouts are made. Rejected: the fee is kept.
      </p>
      <StepMessages error={step.error} ok={step.ok} />
    </div>
  );
}
