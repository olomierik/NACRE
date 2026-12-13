'use client';

import type { SpendVaultRules } from '@aetherpay/core';
import { useActionState } from 'react';
import type { ActionState } from '@/actions/state';
import { Button, FormMessage, Input, Label, Select } from '@/components/ui';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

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

export function SpendFields({ rules }: { rules?: SpendVaultRules | undefined }) {
  const l = rules?.policy.limits ?? {};
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field id="perRequest" label="Max per payment (USD)">
        <Input
          id="perRequest"
          name="perRequest"
          inputMode="decimal"
          placeholder="0.10"
          defaultValue={l.perRequest ?? ''}
        />
      </Field>
      <Field id="daily" label="Max per day (USD)">
        <Input
          id="daily"
          name="daily"
          inputMode="decimal"
          placeholder="5"
          defaultValue={l.daily ?? ''}
        />
      </Field>
      <Field id="total" label="Max while sealed (USD)" hint="Counted from the moment of sealing.">
        <Input
          id="total"
          name="total"
          inputMode="decimal"
          placeholder="50"
          defaultValue={l.total ?? ''}
        />
      </Field>
      <Field id="hourly" label="Max per hour (USD)">
        <Input id="hourly" name="hourly" inputMode="decimal" defaultValue={l.hourly ?? ''} />
      </Field>
      <Field id="monthly" label="Max per month (USD)">
        <Input id="monthly" name="monthly" inputMode="decimal" defaultValue={l.monthly ?? ''} />
      </Field>
      <Field
        id="approvalAbove"
        label="A person approves above (USD)"
        hint="Leave empty for no approvals."
      >
        <Input
          id="approvalAbove"
          name="approvalAbove"
          inputMode="decimal"
          placeholder="1"
          defaultValue={rules?.approvalAbove ?? ''}
        />
      </Field>
      <div className="sm:col-span-3">
        <Field
          id="domains"
          label="Only these sites (optional)"
          hint='Space or comma separated, e.g. "api.example.com *.data.io". Empty = any site.'
        >
          <Input
            id="domains"
            name="domains"
            defaultValue={rules?.policy.allow.domains?.join(' ') ?? ''}
          />
        </Field>
      </div>
      <div className="sm:col-span-3">
        <Field id="payTo" label="Only these recipient addresses (optional)">
          <Input
            id="payTo"
            name="payTo"
            defaultValue={rules?.policy.allow.payTo?.join(' ') ?? ''}
          />
        </Field>
      </div>
      <label className="inline-flex items-center gap-2 text-sm sm:col-span-3">
        <input
          type="checkbox"
          name="testnetOnly"
          defaultChecked={rules?.policy.testnetOnly ?? false}
        />
        Test networks only
      </label>
      <div className="space-y-3 rounded-md border p-3 sm:col-span-3">
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="requireBond"
            defaultChecked={rules?.policy.requireBond !== undefined}
          />
          Only pay bonded APIs
        </label>
        <p className="text-xs text-muted-foreground">
          The agent can only pay endpoints covered by an active Bonded API Guarantee, so a bad call
          can be paid back from the provider&apos;s bond.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="minBondUsd" label="Minimum bond (USD, optional)">
            <Input
              id="minBondUsd"
              name="minBondUsd"
              inputMode="decimal"
              placeholder="5000"
              defaultValue={rules?.policy.requireBond?.minBondUsd ?? ''}
            />
          </Field>
          <Field
            id="minUptimePct"
            label="Minimum 30-day uptime (%, optional)"
            hint="Between 90 and 100. APIs with no record yet are refused."
          >
            <Input
              id="minUptimePct"
              name="minUptimePct"
              inputMode="decimal"
              placeholder="99.5"
              defaultValue={rules?.policy.requireBond?.minUptimePct ?? ''}
            />
          </Field>
        </div>
      </div>
    </div>
  );
}

export function NewVaultForm({
  action,
  agents,
}: {
  action: Action;
  agents: Array<{ id: string; name: string }>;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Locked budgets for an agent that pays for APIs and data (real USDC via x402). Pair it with
        bonded APIs: the vault caps what the agent spends, the bond pays back bad calls.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="v-name" label="Name">
          <Input id="v-name" name="name" placeholder="Research budget" maxLength={80} required />
        </Field>
        <Field id="v-agent" label="Agent">
          <Select id="v-agent" name="agentId" required>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <SpendFields />
      <div>
        <Button disabled={pending || agents.length === 0}>
          {pending ? 'Creating…' : 'Create draft vault'}
        </Button>
        <p className="mt-1 text-xs text-muted-foreground">
          Drafts can be edited freely. Nothing is enforced until you seal the vault.
        </p>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function RulesForm({
  action,
  spend,
  sealed,
}: {
  action: Action;
  spend?: SpendVaultRules;
  sealed: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-4">
      <SpendFields rules={spend} />
      <div>
        <Button disabled={pending}>
          {pending ? 'Saving…' : sealed ? 'Tighten rules' : 'Save rules'}
        </Button>
        {sealed ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Sealed: changes that loosen any rule are refused, for everyone.
          </p>
        ) : null}
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function SealForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      <Field id="hours" label="Seal for">
        <Select id="hours" name="hours" defaultValue="24">
          <option value="1">1 hour</option>
          <option value="8">8 hours</option>
          <option value="24">1 day</option>
          <option value="72">3 days</option>
          <option value="168">1 week</option>
          <option value="720">30 days</option>
        </Select>
      </Field>
      <Field id="confirm" label='Type "SEAL" to confirm'>
        <Input id="confirm" name="confirm" autoComplete="off" className="w-32" />
      </Field>
      <Button disabled={pending}>{pending ? 'Sealing…' : 'Seal vault'}</Button>
      <div className="w-full">
        <FormMessage state={state} />
      </div>
    </form>
  );
}
