'use client';

import type { SpendVaultRules, TradeVaultRules } from '@aetherpay/core';
import { useActionState, useState } from 'react';
import type { ActionState } from '@/actions/state';
import { AssetIcon } from '@/components/asset-icon';
import { Button, FormMessage, Input, Label, Select } from '@/components/ui';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface MarketOption {
  symbol: string;
  name: string;
  logo?: string | null;
  kind: 'STOCK' | 'CRYPTO';
}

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
    </div>
  );
}

export function TradeFields({
  rules,
  markets,
  showCash,
}: {
  rules?: TradeVaultRules | undefined;
  markets: MarketOption[];
  showCash: boolean;
}) {
  const [limit, setLimit] = useState(Boolean(rules?.symbols));
  const chosen = new Set(rules?.symbols ?? []);
  const groups: Array<[string, MarketOption[]]> = [
    ['Stock tokens', markets.filter((m) => m.kind === 'STOCK')],
    ['Coins', markets.filter((m) => m.kind === 'CRYPTO')],
  ];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {showCash ? (
          <Field
            id="startingCash"
            label="Paper balance (USD)"
            hint="Simulated money; prices are live."
          >
            <Input
              id="startingCash"
              name="startingCash"
              inputMode="decimal"
              defaultValue="1000"
              required
            />
          </Field>
        ) : null}
        <Field
          id="maxSessionLoss"
          label="Stop buying at a loss of (USD)"
          hint="Realized plus open positions at live prices."
        >
          <Input
            id="maxSessionLoss"
            name="maxSessionLoss"
            inputMode="decimal"
            defaultValue={rules?.maxSessionLoss ?? '50'}
            required
          />
        </Field>
        <Field id="maxOrder" label="Max per buy (USD)">
          <Input
            id="maxOrder"
            name="maxOrder"
            inputMode="decimal"
            defaultValue={rules?.maxOrder ?? '100'}
            required
          />
        </Field>
        <Field id="maxExposure" label="Max held at once (USD, at cost)">
          <Input
            id="maxExposure"
            name="maxExposure"
            inputMode="decimal"
            defaultValue={rules?.maxExposure ?? '500'}
            required
          />
        </Field>
        <Field id="maxLosingStreak" label="Losing sells in a row before stopping" hint="0 = off">
          <Input
            id="maxLosingStreak"
            name="maxLosingStreak"
            inputMode="numeric"
            defaultValue={String(rules?.maxLosingStreak ?? 3)}
          />
        </Field>
        <Field id="maxOrders" label="Max buys this session" hint="0 = off">
          <Input
            id="maxOrders"
            name="maxOrders"
            inputMode="numeric"
            defaultValue={String(rules?.maxOrders ?? 20)}
          />
        </Field>
        <Field id="cooldownMinutes" label="Wait after a losing sell (minutes)">
          <Input
            id="cooldownMinutes"
            name="cooldownMinutes"
            inputMode="numeric"
            defaultValue={String(Math.round((rules?.cooldownAfterLossSec ?? 900) / 60))}
          />
        </Field>
        <Field
          id="maxPriceAgeMinutes"
          label="Refuse prices older than (minutes)"
          hint="Stock prices pause outside market hours."
        >
          <Input
            id="maxPriceAgeMinutes"
            name="maxPriceAgeMinutes"
            inputMode="numeric"
            defaultValue={String(Math.round((rules?.maxPriceAgeSec ?? 7_200) / 60))}
          />
        </Field>
      </div>
      <label className="inline-flex items-center gap-2 text-sm">
        <input type="checkbox" name="agentMaySell" defaultChecked={rules?.agentMaySell ?? true} />
        The agent may sell (you can always sell)
      </label>
      <div className="space-y-2">
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={limit}
            onChange={(e) => {
              setLimit(e.target.checked);
            }}
          />
          Only some markets
        </label>
        {limit ? (
          <div className="space-y-3 rounded-md border p-3">
            {groups.map(([title, ms]) => (
              <fieldset key={title}>
                <legend className="text-xs font-medium text-muted-foreground">{title}</legend>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1.5">
                  {ms.map((m) => (
                    <label
                      key={m.symbol}
                      className="inline-flex items-center gap-1.5 text-sm"
                      title={m.name}
                    >
                      <input
                        type="checkbox"
                        name="symbols"
                        value={m.symbol}
                        defaultChecked={chosen.has(m.symbol)}
                      />
                      <AssetIcon src={m.logo ?? null} symbol={m.symbol} size={16} />
                      {m.symbol}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function NewVaultForm({
  action,
  agents,
  markets,
}: {
  action: Action;
  agents: Array<{ id: string; name: string }>;
  markets: MarketOption[];
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [kind, setKind] = useState<'spend' | 'trade'>('spend');
  return (
    <form action={formAction} className="space-y-4">
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">Vault type</legend>
        {(
          [
            [
              'spend',
              'Spending vault',
              'Locked budgets for an agent that pays for APIs and data (real USDC via x402).',
            ],
            [
              'trade',
              'Trading vault',
              'Locked risk limits for an agent that trades stock tokens and major coins (paper money, live prices).',
            ],
          ] as const
        ).map(([k, title, text]) => (
          <label
            key={k}
            className={`cursor-pointer rounded-md border p-3 text-sm ${kind === k ? 'border-primary bg-primary/5' : ''}`}
          >
            <input
              type="radio"
              name="kind"
              value={k}
              checked={kind === k}
              onChange={() => {
                setKind(k);
              }}
              className="mr-2"
            />
            <span className="font-medium">{title}</span>
            <p className="mt-1 text-muted-foreground">{text}</p>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="v-name" label="Name">
          <Input
            id="v-name"
            name="name"
            placeholder={kind === 'spend' ? 'Research budget' : 'Momentum bot, week 1'}
            maxLength={80}
            required
          />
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
      {kind === 'spend' ? <SpendFields /> : <TradeFields markets={markets} showCash />}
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
  kind,
  spend,
  trade,
  markets,
  sealed,
}: {
  action: Action;
  kind: 'SPEND' | 'TRADE';
  spend?: SpendVaultRules;
  trade?: TradeVaultRules;
  markets: MarketOption[];
  sealed: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-4">
      {kind === 'SPEND' ? (
        <SpendFields rules={spend} />
      ) : (
        <TradeFields rules={trade} markets={markets} showCash={false} />
      )}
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

export function SellButton({ action, label }: { action: Action; label: string }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="inline-flex flex-col items-end gap-1">
      <Button size="sm" variant="outline" disabled={pending}>
        {pending ? 'Selling…' : label}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
