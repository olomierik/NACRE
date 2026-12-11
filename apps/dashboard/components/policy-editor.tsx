'use client';

/**
 * Natural-language policy flow: English → compile (preview only) → review the
 * deterministic summary + JSON → save. The JSON stays editable; the server validates it
 * again on save, so what is enforced is always a schema-valid policy.
 */
import { AlertTriangle, Sparkles } from 'lucide-react';
import { useActionState, useState } from 'react';
import type { CompileState, SaveState } from '@/actions/policies';
import { Button, FormMessage, Input, Label, Select, Textarea } from '@/components/ui';

type CompileAction = (prev: CompileState, form: FormData) => Promise<CompileState>;
type SaveAction = (prev: SaveState, form: FormData) => Promise<SaveState>;

const EXAMPLES = [
  'Spend at most $5 a day and $0.25 per request. Only pay api.weather.example and data.example.com. USDC on Base only.',
  'Testnet only. No more than 30 payments per minute.',
  'Max $100 per month, weekdays between 9am and 6pm Europe/Berlin, never pay sketchy.example.',
];

const EMPTY_RULES = JSON.stringify(
  { version: 1, limits: { daily: '5' }, allow: {}, deny: {} },
  null,
  2,
);

export function PolicyEditor({
  compile,
  save,
  agents,
  defaultAgentId,
}: {
  compile: CompileAction;
  save: SaveAction;
  agents: Array<{ id: string; name: string }>;
  defaultAgentId?: string | undefined;
}) {
  const [compiled, compileAction, compiling] = useActionState(compile, {});
  const [saved, saveAction, saving] = useActionState(save, {});
  const [text, setText] = useState('');
  const rulesJson = compiled.policy ? JSON.stringify(compiled.policy, null, 2) : EMPTY_RULES;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form action={compileAction} className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="policy-text">Describe the policy in plain English</Label>
          <Textarea
            id="policy-text"
            name="text"
            rows={6}
            maxLength={4000}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
            placeholder={EXAMPLES[0]}
            required
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              className="rounded-full border px-2.5 py-1 text-left text-xs text-muted-foreground hover:bg-muted"
              onClick={() => {
                setText(ex);
              }}
            >
              {ex.length > 60 ? `${ex.slice(0, 60)}…` : ex}
            </button>
          ))}
        </div>
        <Button disabled={compiling || !text.trim()}>
          <Sparkles className="size-4" aria-hidden />
          {compiling ? 'Compiling…' : 'Compile to rules'}
        </Button>
        <FormMessage state={compiled} />

        {compiled.summary ? (
          <div className="space-y-3 rounded-md border p-3">
            <div>
              <p className="text-sm font-medium">What will be enforced</p>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {compiled.summary.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                This summary is generated from the rules themselves, not by the model. Compiled by{' '}
                {compiled.compiledBy}.
              </p>
            </div>
            {compiled.warnings?.length ? (
              <div className="rounded-md bg-warning/15 p-2 text-sm">
                {compiled.warnings.map((w) => (
                  <p key={w} className="flex gap-1.5">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {w}
                  </p>
                ))}
              </div>
            ) : null}
            {compiled.unsupported?.length ? (
              <div className="text-sm">
                <p className="font-medium">Not enforceable, ignored</p>
                <ul className="list-disc pl-5 text-muted-foreground">
                  {compiled.unsupported.map((u) => (
                    <li key={u}>{u}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </form>

      <form action={saveAction} className="space-y-3" key={rulesJson}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="policy-name">Name</Label>
            <Input
              id="policy-name"
              name="name"
              defaultValue={compiled.policy ? 'Compiled policy' : 'Policy'}
              maxLength={80}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="policy-scope">Applies to</Label>
            <Select id="policy-scope" name="agentId" defaultValue={defaultAgentId ?? ''}>
              <option value="">Whole project (all agents combined)</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  Agent: {a.name}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="policy-rules">Rules (JSON, editable)</Label>
          <Textarea
            id="policy-rules"
            name="rules"
            rows={14}
            defaultValue={rulesJson}
            className="font-mono text-xs"
            spellCheck={false}
          />
        </div>
        <input
          type="hidden"
          name="sourceText"
          value={compiled.policy ? (compiled.text ?? '') : ''}
        />
        <input type="hidden" name="compiledBy" value={compiled.compiledBy ?? 'manual'} />
        <Button disabled={saving}>{saving ? 'Saving…' : 'Save and enforce'}</Button>
        <FormMessage state={saved} />
      </form>
    </div>
  );
}
