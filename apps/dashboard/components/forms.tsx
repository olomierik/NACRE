'use client';

/**
 * Client forms bound to server actions with useActionState. Secrets returned by an
 * action (API keys, webhook secrets) are rendered once and never stored client-side.
 */
import { Check, Copy } from 'lucide-react';
import { useActionState, useState } from 'react';
import type { ActionState } from '@/actions/state';
import { Button, FormMessage, Input, Label, Select } from '@/components/ui';

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function SecretOnce({ secret, label }: { secret: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-md border border-warning/60 bg-warning/10 p-3">
      <p className="text-sm font-medium">{label}</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="block flex-1 overflow-x-auto rounded bg-muted px-2 py-1.5 font-mono text-xs">
          {secret}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(secret).then(() => {
              setCopied(true);
            });
          }}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

export function CreateProjectForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      <div className="min-w-[min(16rem,100%)] flex-1 space-y-1.5">
        <Label htmlFor="name">Project name</Label>
        <Input
          id="name"
          name="name"
          placeholder="Weather agents"
          required
          minLength={2}
          maxLength={80}
        />
      </div>
      <Button disabled={pending}>{pending ? 'Creating…' : 'Create project'}</Button>
      <div className="w-full">
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function CreateKeyForm({
  action,
  agents,
  fixedAgentId,
}: {
  action: Action;
  agents: Array<{ id: string; name: string }>;
  fixedAgentId?: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [kind, setKind] = useState(fixedAgentId ? 'agent' : 'server');
  return (
    <form action={formAction} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="key-name">Name</Label>
          <Input id="key-name" name="name" placeholder="production" maxLength={80} />
        </div>
        {fixedAgentId ? (
          <>
            <input type="hidden" name="kind" value="agent" />
            <input type="hidden" name="agentId" value={fixedAgentId} />
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="key-kind">Type</Label>
              <Select
                id="key-kind"
                name="kind"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                }}
              >
                <option value="server">Server key (paid endpoints)</option>
                <option value="agent">Agent key (one agent)</option>
              </Select>
            </div>
            {kind === 'agent' ? (
              <div className="space-y-1.5">
                <Label htmlFor="key-agent">Agent</Label>
                <Select id="key-agent" name="agentId" required>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
          </>
        )}
      </div>
      <Button disabled={pending || (kind === 'agent' && agents.length === 0 && !fixedAgentId)}>
        {pending ? 'Creating…' : 'Create key'}
      </Button>
      <FormMessage state={state.secret ? {} : state} />
      {state.secret ? <SecretOnce secret={state.secret} label={state.ok ?? 'New key'} /> : null}
    </form>
  );
}

export function CreateAgentForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="agent-name">Name</Label>
        <Input id="agent-name" name="name" placeholder="research-bot" required />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="agent-budget">Daily budget (USD, optional)</Label>
        <Input id="agent-budget" name="dailyBudget" placeholder="5.00" inputMode="decimal" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="agent-wallet">Wallet address (optional, informational)</Label>
        <Input id="agent-wallet" name="walletAddress" placeholder="0x…" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="agent-desc">Description</Label>
        <Input id="agent-desc" name="description" placeholder="Buys market data for reports" />
      </div>
      <div className="sm:col-span-2">
        <Button disabled={pending}>{pending ? 'Creating…' : 'Create agent'}</Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function WebhookForm({
  action,
  eventTypes,
}: {
  action: Action;
  eventTypes: readonly string[];
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="wh-url">Endpoint URL</Label>
          <Input
            id="wh-url"
            name="url"
            type="url"
            placeholder="https://example.com/webhooks/privex"
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wh-desc">Description</Label>
          <Input id="wh-desc" name="description" placeholder="Slack alerts" />
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-medium">Events (none selected = all)</legend>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {eventTypes
            .filter((t) => t !== 'webhook.test')
            .map((t) => (
              <label key={t} className="inline-flex items-center gap-1.5 text-sm">
                <input type="checkbox" name="events" value={t} /> {t}
              </label>
            ))}
        </div>
      </fieldset>
      <Button disabled={pending}>{pending ? 'Adding…' : 'Add endpoint'}</Button>
      <FormMessage state={state.secret ? {} : state} />
      {state.secret ? (
        <SecretOnce secret={state.secret} label={state.ok ?? 'Signing secret'} />
      ) : null}
    </form>
  );
}

export function FacilitatorForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-3">
      <div className="space-y-1.5">
        <Label htmlFor="f-slug">Id</Label>
        <Input id="f-slug" name="slug" placeholder="cdp" required />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="f-name">Name</Label>
        <Input id="f-name" name="name" placeholder="Coinbase CDP" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="f-url">Base URL</Label>
        <Input
          id="f-url"
          name="url"
          type="url"
          placeholder="https://facilitator.example.com"
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="f-flat">Flat fee (USD)</Label>
        <Input id="f-flat" name="feeFlatUsd" placeholder="0.001" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="f-bps">Fee (basis points)</Label>
        <Input id="f-bps" name="feeBps" placeholder="0" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="f-prio">Priority (lower first)</Label>
        <Input id="f-prio" name="priority" placeholder="0" />
      </div>
      <div className="space-y-1.5 sm:col-span-3">
        <Label htmlFor="f-auth">Authorization header (optional, stored encrypted)</Label>
        <Input
          id="f-auth"
          name="authHeader"
          type="password"
          autoComplete="off"
          placeholder="Bearer …"
        />
      </div>
      <div className="sm:col-span-3">
        <Button disabled={pending}>{pending ? 'Adding…' : 'Add facilitator'}</Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function ProjectSettingsForm({
  action,
  project,
  disabled,
}: {
  action: Action;
  project: {
    name: string;
    payToEvm: string | null;
    payToSvm: string | null;
    routingStrategy: string;
  };
  disabled: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="p-name">Name</Label>
        <Input id="p-name" name="name" defaultValue={project.name} disabled={disabled} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="p-strategy">Hosted routing strategy</Label>
        <Select
          id="p-strategy"
          name="routingStrategy"
          defaultValue={project.routingStrategy}
          disabled={disabled}
        >
          <option value="balanced">Balanced (fee, latency, success)</option>
          <option value="cheapest">Cheapest</option>
          <option value="fastest">Fastest</option>
          <option value="reliable">Most reliable</option>
          <option value="priority">Fixed priority</option>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="p-evm">Default EVM payout address</Label>
        <Input
          id="p-evm"
          name="payToEvm"
          defaultValue={project.payToEvm ?? ''}
          placeholder="0x…"
          disabled={disabled}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="p-svm">Default Solana payout address</Label>
        <Input
          id="p-svm"
          name="payToSvm"
          defaultValue={project.payToSvm ?? ''}
          disabled={disabled}
        />
      </div>
      <div className="sm:col-span-2">
        <Button disabled={pending || disabled}>{pending ? 'Saving…' : 'Save'}</Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function PauseForm({ action }: { action: (form: FormData) => Promise<void> }) {
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <Input
        name="reason"
        placeholder="Reason (optional)"
        maxLength={200}
        className="w-64"
        aria-label="Pause reason, sent in the agent.paused webhook"
      />
      <Button variant="destructive">Pause agent</Button>
    </form>
  );
}
