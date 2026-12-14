'use client';

import { startTransition, useActionState, useState } from 'react';
import { encodeFunctionData, erc20Abi, getAddress } from 'viem';
import type { ActionState } from '@/actions/state';
import type { TryState } from '@/actions/skills';
import { SecretOnce } from '@/components/forms';
import { Button, FormMessage, Input, Label, Select, Textarea } from '@/components/ui';
import { getWallet, walletError, type WalletKind } from '@/lib/browser-wallet';
import { switchChain, waitForReceipt } from '@/lib/eip1193';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;
type NoFormAction = (prev: ActionState) => Promise<ActionState>;

export interface SkillDraftValues {
  slug?: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  kind: 'INSTRUCTIONS' | 'ENDPOINT';
  instructions: string;
  endpointUrl: string;
  inputHint: string;
  priceUsd: string;
  freeTrialRuns: number;
}

export const EMPTY_DRAFT: SkillDraftValues = {
  name: '',
  summary: '',
  description: '',
  category: 'productivity',
  kind: 'INSTRUCTIONS',
  instructions: '',
  endpointUrl: '',
  inputHint: '',
  priceUsd: '0.05',
  freeTrialRuns: 3,
};

export function SkillDraftForm({
  action,
  categories,
  initial,
  isNew,
}: {
  action: Action;
  categories: { id: string; label: string }[];
  initial: SkillDraftValues;
  isNew: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [kind, setKind] = useState(initial.kind);
  return (
    <form action={formAction} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="sk-name">Name</Label>
          <Input id="sk-name" name="name" required defaultValue={initial.name} maxLength={80} />
        </div>
        {isNew ? (
          <div className="space-y-1.5">
            <Label htmlFor="sk-slug">Address (cannot change later)</Label>
            <Input
              id="sk-slug"
              name="slug"
              required
              placeholder="invoice-extractor"
              pattern="[a-z0-9][a-z0-9-]{1,46}[a-z0-9]"
              defaultValue={initial.slug ?? ''}
            />
          </div>
        ) : null}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="sk-summary">One-line summary</Label>
          <Input
            id="sk-summary"
            name="summary"
            required
            maxLength={200}
            defaultValue={initial.summary}
            placeholder="Pulls the totals, dates and line items out of an invoice as JSON"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sk-category">Category</Label>
          <Select id="sk-category" name="category" defaultValue={initial.category}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sk-kind">How it runs</Label>
          <Select
            id="sk-kind"
            name="kind"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as typeof kind);
            }}
          >
            <option value="INSTRUCTIONS">Instructions (the AI follows them)</option>
            <option value="ENDPOINT">My endpoint (my server runs it)</option>
          </Select>
        </div>
      </div>

      {kind === 'ENDPOINT' ? (
        <div className="space-y-1.5">
          <Label htmlFor="sk-endpoint">Endpoint (https)</Label>
          <Input
            id="sk-endpoint"
            name="endpointUrl"
            required
            defaultValue={initial.endpointUrl}
            placeholder="https://api.example.com/skills/invoice"
          />
          <p className="text-xs text-muted-foreground">
            We POST <span className="font-mono">{'{ skill, version, runId, test, input }'}</span>{' '}
            signed with your secret (header{' '}
            <span className="font-mono">Privex-Skill-Signature</span>
            ). Answer with <span className="font-mono">{'{ "output": "…" }'}</span> or plain text
            within 30 seconds.
          </p>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="sk-instructions">
          {kind === 'INSTRUCTIONS' ? 'Instructions' : 'Usage notes for the buyer’s AI (optional)'}
        </Label>
        <Textarea
          id="sk-instructions"
          name="instructions"
          rows={kind === 'INSTRUCTIONS' ? 10 : 3}
          defaultValue={initial.instructions}
          placeholder={
            kind === 'INSTRUCTIONS'
              ? 'You extract invoices. Read the input and return JSON with these fields…'
              : 'Send one invoice at a time. Output is JSON.'
          }
        />
        {kind === 'INSTRUCTIONS' ? (
          <p className="text-xs text-muted-foreground">
            Buyers never see these on the website. A buyer’s AI receives them when it uses the
            skill, so write them as a procedure for an AI.
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="sk-hint">What to send as input</Label>
        <Input
          id="sk-hint"
          name="inputHint"
          required
          maxLength={500}
          defaultValue={initial.inputHint}
          placeholder="The text of one invoice"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sk-description">Description (optional)</Label>
        <Textarea
          id="sk-description"
          name="description"
          rows={4}
          defaultValue={initial.description}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="sk-price">Price per use (USD, 0 for free)</Label>
          <Input
            id="sk-price"
            name="priceUsd"
            inputMode="decimal"
            defaultValue={initial.priceUsd}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sk-trials">Free tries per buyer</Label>
          <Input
            id="sk-trials"
            name="freeTrialRuns"
            type="number"
            min={0}
            max={20}
            defaultValue={initial.freeTrialRuns}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        You keep 85% of each paid use. Failed runs are never charged.
      </p>
      <Button disabled={pending}>
        {pending ? 'Saving…' : isNew ? 'Create draft' : 'Save draft'}
      </Button>
      <FormMessage state={state} />
      {state.secret ? <SecretOnce secret={state.secret} label="Endpoint signing secret" /> : null}
    </form>
  );
}

export function TestForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="t-name">Test name</Label>
          <Input id="t-name" name="name" required maxLength={80} placeholder="Simple invoice" />
        </div>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" name="hidden" /> Hidden from buyers (still graded)
        </label>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="t-input">Input</Label>
        <Textarea id="t-input" name="input" rows={4} required />
      </div>
      <p className="text-sm font-medium">The output must…</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="t-must">Contain (one per line)</Label>
          <Textarea id="t-must" name="mustContain" rows={3} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="t-mustnot">Not contain (one per line)</Label>
          <Textarea id="t-mustnot" name="mustNotContain" rows={3} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="jsonValid" /> Be valid JSON
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Input name="jsonPath" placeholder="JSON field, e.g. total" aria-label="JSON field" />
          <Input name="jsonValue" placeholder="equals, e.g. 120.5" aria-label="JSON value" />
        </div>
        <Input name="minLength" type="number" min={1} placeholder="At least N characters" />
        <Input name="maxLength" type="number" min={1} placeholder="At most N characters" />
        <Input name="maxSeconds" inputMode="decimal" placeholder="Finish within N seconds" />
      </div>
      <Button disabled={pending}>{pending ? 'Adding…' : 'Add test'}</Button>
      <FormMessage state={state} />
    </form>
  );
}

/** A button that runs a server action with no fields and shows the result. */
export function ActionButton({
  action,
  label,
  busyLabel,
  variant,
}: {
  action: NoFormAction;
  label: string;
  busyLabel: string;
  variant?: 'default' | 'outline';
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-2">
      <Button variant={variant ?? 'default'} disabled={pending}>
        {pending ? busyLabel : label}
      </Button>
      <FormMessage state={state} />
      {state.secret ? <SecretOnce secret={state.secret} label="Endpoint signing secret" /> : null}
    </form>
  );
}

export function TryForm({
  action,
  projects,
  inputHint,
  example,
}: {
  action: (prev: TryState, form: FormData) => Promise<TryState>;
  projects: { id: string; name: string }[];
  inputHint: string;
  example: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-3">
      <Textarea
        name="input"
        rows={5}
        defaultValue={example}
        placeholder={inputHint}
        aria-label="Input"
      />
      <div className="flex flex-wrap items-center gap-2">
        {projects.length > 1 ? (
          <Select name="projectId" defaultValue={projects[0]?.id} aria-label="Project">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        ) : (
          <input type="hidden" name="projectId" value={projects[0]?.id ?? ''} />
        )}
        <Button disabled={pending}>{pending ? 'Running…' : 'Run it'}</Button>
      </div>
      <FormMessage state={state} />
      {state.output !== undefined ? (
        <div className="space-y-1">
          <pre className="max-h-96 overflow-auto rounded-md border bg-black/30 p-3 text-xs whitespace-pre-wrap">
            {state.output}
          </pre>
          <p className="text-xs text-muted-foreground">{state.meta}</p>
        </div>
      ) : null}
    </form>
  );
}

export function LimitsForm({
  action,
  dailyUsd,
  perRunUsd,
}: {
  action: Action;
  dailyUsd: string;
  perRunUsd: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label className="text-xs">Per day ($)</Label>
        <Input name="dailyUsd" defaultValue={dailyUsd} inputMode="decimal" className="w-24" />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Per run ($)</Label>
        <Input name="perRunUsd" defaultValue={perRunUsd} inputMode="decimal" className="w-24" />
      </div>
      <Button size="sm" variant="outline" disabled={pending}>
        Save
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export interface PayChain {
  chainId: number;
  name: string;
  usdc: string;
}

/** Sends USDC from the signed-in wallet to the treasury, then credits it. */
export function CreditTopUp({
  action,
  chains,
  treasury,
}: {
  action: Action;
  chains: PayChain[];
  treasury: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [chainId, setChainId] = useState(chains[0]?.chainId ?? 8453);
  const [amount, setAmount] = useState('10');
  const [txHash, setTxHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chain = chains.find((c) => c.chainId === chainId);

  async function pay(kind: WalletKind) {
    if (!chain) return;
    const usd = Number(amount);
    if (!Number.isFinite(usd) || usd < 1 || usd > 10_000) {
      setError('Top up between $1 and $10,000.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const eth = await getWallet(kind);
      const [from] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (!from) throw new Error('Connect a wallet account');
      await switchChain(eth, chain.chainId);
      const data = encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [getAddress(treasury), BigInt(Math.round(usd * 1e6))],
      });
      const hash = (await eth.request({
        method: 'eth_sendTransaction',
        params: [{ from, to: chain.usdc, data }],
      })) as string;
      setTxHash(hash);
      if (!(await waitForReceipt(eth, hash))) throw new Error('The payment failed on chain.');
      const form = new FormData();
      form.set('chainId', String(chain.chainId));
      form.set('txHash', hash);
      startTransition(() => {
        formAction(form);
      });
    } catch (e) {
      setError(walletError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="tu-chain" className="text-xs">
            Network
          </Label>
          <Select
            id="tu-chain"
            value={chainId}
            onChange={(e) => {
              setChainId(Number(e.target.value));
            }}
          >
            {chains.map((c) => (
              <option key={c.chainId} value={c.chainId}>
                {c.name} (USDC)
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="tu-amount" className="text-xs">
            Amount ($)
          </Label>
          <Input
            id="tu-amount"
            value={amount}
            inputMode="decimal"
            className="w-28"
            onChange={(e) => {
              setAmount(e.target.value);
            }}
          />
        </div>
        <Button
          disabled={busy || pending}
          onClick={() => {
            void pay('browser');
          }}
        >
          {busy ? 'Waiting for the wallet…' : 'Add credit'}
        </Button>
        <Button
          variant="outline"
          disabled={busy || pending}
          onClick={() => {
            void pay('passkey');
          }}
        >
          Pay with passkey wallet
        </Button>
      </div>
      <form action={formAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="chainId" value={chainId} />
        <Input
          name="txHash"
          value={txHash}
          className="max-w-md"
          placeholder="Already paid? 0x… transaction hash"
          aria-label="Transaction hash"
          onChange={(e) => {
            setTxHash(e.target.value.trim());
          }}
        />
        <Button variant="outline" disabled={pending || !txHash}>
          {pending ? 'Checking…' : 'Check payment'}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      ) : null}
      <FormMessage state={state} />
    </div>
  );
}

/** A small form for admin and payout actions: plain fields, a result line. */
export function SimpleForm({
  action,
  children,
  submit,
}: {
  action: Action;
  children: React.ReactNode;
  submit: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        {children}
        <Button size="sm" variant="outline" disabled={pending}>
          {submit}
        </Button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <Input readOnly value={value} className="font-mono" aria-label="Connector URL" />
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
          });
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
