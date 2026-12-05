'use client';

import { AlertTriangleIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { AdminGate, selectClass } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAdminModels, useAdminMutation, useAdminProviders, type AdminModel } from '@/lib/admin';

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

type ModelForm = {
  slug: string;
  displayName: string;
  vendor: string;
  contextLength: string;
  maxOutputTokens: string;
  inputPricePer1M: string;
  outputPricePer1M: string;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsJsonMode: boolean;
  active: boolean;
  minerModelName: string;
};

function ModelDialog({ model, onClose }: { model: AdminModel | null; onClose: () => void }) {
  const [f, setF] = useState<ModelForm>(
    model
      ? {
          slug: model.slug,
          displayName: model.displayName,
          vendor: model.vendor,
          contextLength: String(model.contextLength),
          maxOutputTokens: String(model.maxOutputTokens),
          inputPricePer1M: model.inputPricePer1M,
          outputPricePer1M: model.outputPricePer1M,
          supportsTools: model.supportsTools,
          supportsVision: model.supportsVision,
          supportsJsonMode: model.supportsJsonMode,
          active: model.active,
          minerModelName: model.minerModelName ?? '',
        }
      : {
          slug: '',
          displayName: '',
          vendor: '',
          contextLength: '',
          maxOutputTokens: '',
          inputPricePer1M: '',
          outputPricePer1M: '',
          supportsTools: false,
          supportsVision: false,
          supportsJsonMode: false,
          active: false,
          minerModelName: '',
        },
  );
  const save = useAdminMutation((body: Record<string, unknown>) =>
    model
      ? { method: 'PATCH', path: `/api/admin/models/${model.id}`, body }
      : { method: 'POST', path: '/api/admin/models', body },
  );
  const set = <K extends keyof ModelForm>(k: K, v: ModelForm[K]) => {
    setF((x) => ({ ...x, [k]: v }));
  };
  const text = (k: keyof ModelForm, mono = false) => (
    <Input
      id={`m-${k}`}
      className={mono ? 'font-mono' : ''}
      value={String(f[k])}
      onChange={(e) => {
        set(k, e.target.value as never);
      }}
    />
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const { slug, ...rest } = f;
            save.mutate(
              {
                ...(model ? {} : { slug }),
                ...rest,
                contextLength: Number(rest.contextLength),
                maxOutputTokens: Number(rest.maxOutputTokens),
                minerModelName: rest.minerModelName.trim() || null,
              },
              { onSuccess: onClose },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>{model ? `Edit ${model.slug}` : 'Add model'}</DialogTitle>
            <DialogDescription>
              Prices are what customers pay, in US dollars per million tokens (up to 6 decimals,
              stored exactly). Changes apply to the next request.
            </DialogDescription>
          </DialogHeader>
          {save.error && <FormAlert>{save.error.message}</FormAlert>}
          {!model && (
            <Field id="m-slug" label="Model id (vendor/model)">
              {text('slug', true)}
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="m-displayName" label="Display name">
              {text('displayName')}
            </Field>
            <Field id="m-vendor" label="Vendor">
              {text('vendor')}
            </Field>
            <Field id="m-inputPricePer1M" label="Input price / 1M ($)">
              {text('inputPricePer1M', true)}
            </Field>
            <Field id="m-outputPricePer1M" label="Output price / 1M ($)">
              {text('outputPricePer1M', true)}
            </Field>
            <Field id="m-contextLength" label="Context length (tokens)">
              {text('contextLength', true)}
            </Field>
            <Field id="m-maxOutputTokens" label="Max output tokens">
              {text('maxOutputTokens', true)}
            </Field>
          </div>
          <Field id="m-minerModelName" label="Served by miners as (optional)">
            {text('minerModelName', true)}
            <p className="text-xs text-muted-foreground">
              The exact model id a Pearl miner’s <code>/v1/models</code> reports. Empty: miners
              can’t serve this model.
            </p>
          </Field>
          <div className="flex flex-wrap gap-5 text-sm">
            {(
              [
                ['supportsTools', 'Tools'],
                ['supportsVision', 'Images'],
                ['supportsJsonMode', 'JSON mode'],
                ['active', 'Active'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-2">
                <Switch
                  checked={f[k]}
                  onCheckedChange={(v) => {
                    set(k, v);
                  }}
                  aria-label={label}
                />{' '}
                {label}
              </label>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="nacre" disabled={save.isPending}>
              {save.isPending && <Loader2Icon className="animate-spin" />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RouteDialog({
  model,
  providerSlug,
  onClose,
}: {
  model: AdminModel;
  providerSlug: string | null;
  onClose: () => void;
}) {
  const providers = useAdminProviders();
  const existing = model.routes.find((r) => r.providerSlug === providerSlug);
  const [provider, setProvider] = useState(providerSlug ?? '');
  const [upstream, setUpstream] = useState(existing?.upstreamModelName ?? '');
  const [costIn, setCostIn] = useState(existing?.costInPer1M ?? '');
  const [costOut, setCostOut] = useState(existing?.costOutPer1M ?? '');
  const [active, setActive] = useState(existing?.active ?? true);
  const save = useAdminMutation(() => ({
    method: 'PUT',
    path: `/api/admin/models/${model.id}/routes/${provider}`,
    body: { upstreamModelName: upstream, costInPer1M: costIn, costOutPer1M: costOut, active },
  }));
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {existing ? 'Edit route' : 'Add route'} · {model.slug}
            </DialogTitle>
            <DialogDescription>
              Use the provider&apos;s exact model name and what they charge us (check their pricing
              page). Customers pay the model&apos;s list price.
            </DialogDescription>
          </DialogHeader>
          {save.error && <FormAlert>{save.error.message}</FormAlert>}
          <Field id="r-provider" label="Provider">
            <select
              id="r-provider"
              className={selectClass}
              value={provider}
              disabled={Boolean(existing)}
              onChange={(e) => {
                setProvider(e.target.value);
              }}
            >
              <option value="">Choose…</option>
              {(providers.data ?? []).map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name} ({p.slug})
                </option>
              ))}
            </select>
          </Field>
          <Field id="r-upstream" label="Upstream model name">
            <Input
              id="r-upstream"
              className="font-mono"
              value={upstream}
              onChange={(e) => {
                setUpstream(e.target.value);
              }}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="r-in" label="Our cost: input / 1M ($)">
              <Input
                id="r-in"
                className="font-mono"
                value={costIn}
                onChange={(e) => {
                  setCostIn(e.target.value);
                }}
              />
            </Field>
            <Field id="r-out" label="Our cost: output / 1M ($)">
              <Input
                id="r-out"
                className="font-mono"
                value={costOut}
                onChange={(e) => {
                  setCostOut(e.target.value);
                }}
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={active} onCheckedChange={setActive} aria-label="Route active" /> Active
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="nacre" disabled={save.isPending || !provider}>
              {save.isPending && <Loader2Icon className="animate-spin" />} Save route
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AliasEditor({
  alias,
  models: initial,
  onDone,
}: {
  alias: string;
  models: string[];
  onDone: () => void;
}) {
  const [name, setName] = useState(alias);
  const [list, setList] = useState(initial.join('\n'));
  const save = useAdminMutation(() => ({
    method: 'PUT',
    path: `/api/admin/aliases/${name.trim()}`,
    body: { models: list.split(/\s+/).filter(Boolean) },
  }));
  const remove = useAdminMutation(() => ({
    method: 'DELETE',
    path: `/api/admin/aliases/${alias}`,
  }));
  return (
    <Card className="p-4">
      {(save.error ?? remove.error) && (
        <FormAlert>{(save.error ?? remove.error)?.message}</FormAlert>
      )}
      <Input
        aria-label="Alias name"
        className="mb-2 font-mono"
        value={name}
        disabled={Boolean(alias)}
        onChange={(e) => {
          setName(e.target.value);
        }}
        placeholder="auto-new"
      />
      <textarea
        aria-label={`Models in ${name || 'new alias'}, in order`}
        rows={4}
        className="w-full rounded-md border border-input bg-white/[0.03] px-3 py-2 font-mono text-xs"
        value={list}
        onChange={(e) => {
          setList(e.target.value);
        }}
      />
      <div className="mt-2 flex justify-end gap-2">
        {alias && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              remove.mutate(undefined, { onSuccess: onDone });
            }}
          >
            Delete
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={save.isPending || !name.trim()}
          onClick={() => {
            save.mutate(undefined, { onSuccess: onDone });
          }}
        >
          Save
        </Button>
      </div>
    </Card>
  );
}

export default function AdminModelsPage() {
  const models = useAdminModels();
  const [editing, setEditing] = useState<AdminModel | 'new' | null>(null);
  const [route, setRoute] = useState<{ model: AdminModel; provider: string | null } | null>(null);
  const [newAlias, setNewAlias] = useState(false);
  const belowCost = (models.data?.data ?? []).filter(
    (m) => m.active && m.routes.some((r) => r.active && r.belowCost),
  );

  return (
    <>
      <PageHeader
        title="Models & prices"
        description="List prices customers pay, provider routes and what each route costs us."
        action={
          <Button
            variant="outline"
            onClick={() => {
              setEditing('new');
            }}
          >
            <PlusIcon /> Add model
          </Button>
        }
      />
      <AdminGate error={models.error} pending={models.isPending}>
        {belowCost.length > 0 && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <span>
              Selling below cost on an active route: {belowCost.map((m) => m.slug).join(', ')}.
            </span>
          </div>
        )}
        <div className="space-y-3">
          {(models.data?.data ?? []).map((m) => (
            <Card key={m.id}>
              <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 font-medium">
                      {m.displayName}
                      {!m.active && <Badge variant="muted">inactive</Badge>}
                    </div>
                    <div className="font-mono text-xs text-muted-foreground">{m.slug}</div>
                  </div>
                  <div className="flex items-center gap-4 font-mono text-sm">
                    <span>
                      ${m.inputPricePer1M} <span className="text-xs text-muted-foreground">in</span>
                    </span>
                    <span>
                      ${m.outputPricePer1M}{' '}
                      <span className="text-xs text-muted-foreground">out</span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditing(m);
                      }}
                    >
                      Edit
                    </Button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-left text-muted-foreground">
                      <tr>
                        <th className="py-1 pr-4 font-medium">Provider</th>
                        <th className="py-1 pr-4 font-medium">Upstream name</th>
                        <th className="py-1 pr-4 text-right font-medium">Our cost in / out</th>
                        <th className="py-1 pr-4 font-medium">State</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {m.routes.map((r) => (
                        <tr key={r.providerSlug} className="border-t border-white/[0.04]">
                          <td className="py-1.5 pr-4">{r.providerName}</td>
                          <td className="py-1.5 pr-4 font-mono">{r.upstreamModelName}</td>
                          <td
                            className={`py-1.5 pr-4 text-right font-mono ${r.belowCost ? 'text-warning' : ''}`}
                          >
                            ${r.costInPer1M} / ${r.costOutPer1M}
                            {r.belowCost && ' · below cost'}
                          </td>
                          <td className="py-1.5 pr-4 text-muted-foreground">
                            {r.active ? 'active' : 'off'}
                          </td>
                          <td className="py-1.5 text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setRoute({ model: m, provider: r.providerSlug });
                              }}
                            >
                              Edit
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-1"
                    onClick={() => {
                      setRoute({ model: m, provider: null });
                    }}
                  >
                    <PlusIcon /> Add route
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="mt-8 flex items-center justify-between">
          <div>
            <h2 className="font-semibold tracking-tight">Aliases</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              One model id per line, in preference order.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setNewAlias(true);
            }}
          >
            <PlusIcon /> Add alias
          </Button>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          {newAlias && (
            <AliasEditor
              alias=""
              models={[]}
              onDone={() => {
                setNewAlias(false);
              }}
            />
          )}
          {(models.data?.aliases ?? []).map((a) => (
            <AliasEditor
              key={`${a.alias}:${a.models.join(',')}`}
              alias={a.alias}
              models={a.models}
              onDone={() => undefined}
            />
          ))}
        </div>
      </AdminGate>
      {editing && (
        <ModelDialog
          model={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      {route && (
        <RouteDialog
          model={route.model}
          providerSlug={route.provider}
          onClose={() => {
            setRoute(null);
          }}
        />
      )}
    </>
  );
}
