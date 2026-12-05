'use client';

import { KeyRoundIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { AdminGate, DataTable, selectClass, Td, Th } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { useAdminMutation, useAdminProviders, type Adapter, type AdminProvider } from '@/lib/admin';

function EditDialog({ p, onClose }: { p: AdminProvider; onClose: () => void }) {
  const [name, setName] = useState(p.name);
  const [baseUrl, setBaseUrl] = useState(p.baseUrl);
  const [timeout, setTimeout_] = useState(String(p.firstTokenTimeoutMs));
  const [unsupported, setUnsupported] = useState(p.unsupportedParams.join(', '));
  const save = useAdminMutation((body: Record<string, unknown>) => ({
    method: 'PATCH',
    path: `/api/admin/providers/${p.slug}`,
    body,
  }));
  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    save.mutate(
      {
        name,
        baseUrl,
        firstTokenTimeoutMs: Number(timeout),
        unsupportedParams: unsupported
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      },
      { onSuccess: onClose },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Edit {p.slug}</DialogTitle>
            <DialogDescription>
              Changes apply to routing immediately and are audit-logged.
            </DialogDescription>
          </DialogHeader>
          {save.error && <FormAlert>{save.error.message}</FormAlert>}
          <div className="grid gap-1.5">
            <Label htmlFor="pv-name">Name</Label>
            <Input
              id="pv-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pv-url">Base URL</Label>
            <Input
              id="pv-url"
              className="font-mono"
              value={baseUrl}
              onChange={(e) => {
                setBaseUrl(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pv-timeout">First-token timeout (ms)</Label>
            <Input
              id="pv-timeout"
              inputMode="numeric"
              className="font-mono"
              value={timeout}
              onChange={(e) => {
                setTimeout_(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pv-unsup">Unsupported parameters (stripped before forwarding)</Label>
            <Input
              id="pv-unsup"
              className="font-mono"
              placeholder="seed, logit_bias"
              value={unsupported}
              onChange={(e) => {
                setUnsupported(e.target.value);
              }}
            />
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

function KeyDialog({ p, onClose }: { p: AdminProvider; onClose: () => void }) {
  const [apiKey, setApiKey] = useState('');
  const set = useAdminMutation((key: string) => ({
    method: 'PUT',
    path: `/api/admin/providers/${p.slug}/key`,
    body: { apiKey: key },
  }));
  const clear = useAdminMutation(() => ({
    method: 'DELETE',
    path: `/api/admin/providers/${p.slug}/key`,
  }));
  const close = () => {
    setApiKey('');
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            set.mutate(apiKey.trim(), { onSuccess: close });
          }}
        >
          <DialogHeader>
            <DialogTitle>Platform key for {p.name}</DialogTitle>
            <DialogDescription>
              Stored encrypted (AES-256-GCM envelope). Only the last four characters are ever shown
              again. Customers can only use it once resale is switched on.
            </DialogDescription>
          </DialogHeader>
          {(set.error ?? clear.error) && (
            <FormAlert>{(set.error ?? clear.error)?.message}</FormAlert>
          )}
          <p className="text-sm text-muted-foreground">
            Current:{' '}
            {p.platformKeyLast4 ? <span className="font-mono">…{p.platformKeyLast4}</span> : 'none'}
          </p>
          <Input
            type="password"
            aria-label="New platform API key"
            placeholder="Paste the provider API key"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
            }}
          />
          <DialogFooter>
            {p.platformKeyLast4 && (
              <Button
                type="button"
                variant="destructive"
                disabled={clear.isPending}
                onClick={() => {
                  clear.mutate(undefined, { onSuccess: close });
                }}
              >
                Remove key
              </Button>
            )}
            <Button
              type="submit"
              variant="nacre"
              disabled={set.isPending || apiKey.trim().length < 8}
            >
              {set.isPending && <Loader2Icon className="animate-spin" />} Save key
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [adapter, setAdapter] = useState<Adapter>('openai_compat');
  const [baseUrl, setBaseUrl] = useState('');
  const create = useAdminMutation((body: Record<string, unknown>) => ({
    method: 'POST',
    path: '/api/admin/providers',
    body,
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
            create.mutate({ slug, name, adapter, baseUrl }, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>Add provider</DialogTitle>
            <DialogDescription>
              Resale starts off. Review the provider&apos;s terms before switching it on.
            </DialogDescription>
          </DialogHeader>
          {create.error && <FormAlert>{create.error.message}</FormAlert>}
          <div className="grid gap-1.5">
            <Label htmlFor="np-slug">Slug</Label>
            <Input
              id="np-slug"
              className="font-mono"
              placeholder="together"
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="np-name">Name</Label>
            <Input
              id="np-name"
              placeholder="Together AI"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="np-adapter">API format</Label>
            <select
              id="np-adapter"
              className={selectClass}
              value={adapter}
              onChange={(e) => {
                setAdapter(e.target.value as Adapter);
              }}
            >
              <option value="openai_compat">OpenAI-compatible</option>
              <option value="anthropic">Anthropic Messages</option>
              <option value="gemini">Google Gemini</option>
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="np-url">Base URL</Label>
            <Input
              id="np-url"
              className="font-mono"
              placeholder="https://api.example.com/v1"
              value={baseUrl}
              onChange={(e) => {
                setBaseUrl(e.target.value);
              }}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="nacre" disabled={create.isPending}>
              {create.isPending && <Loader2Icon className="animate-spin" />} Add provider
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminProvidersPage() {
  const providers = useAdminProviders();
  const [editing, setEditing] = useState<AdminProvider | null>(null);
  const [keyFor, setKeyFor] = useState<AdminProvider | null>(null);
  const [creating, setCreating] = useState(false);
  const update = useAdminMutation((v: { slug: string; body: Record<string, unknown> }) => ({
    method: 'PATCH',
    path: `/api/admin/providers/${v.slug}`,
    body: v.body,
  }));

  return (
    <>
      <PageHeader
        title="Providers"
        description="Upstream APIs, their platform keys and whether Erica CFO Labs may resell them."
        action={
          <Button
            variant="outline"
            onClick={() => {
              setCreating(true);
            }}
          >
            <PlusIcon /> Add provider
          </Button>
        }
      />
      {update.error && (
        <div className="mb-4">
          <FormAlert>{update.error.message}</FormAlert>
        </div>
      )}
      <AdminGate error={providers.error} pending={providers.isPending}>
        <DataTable
          head={
            <>
              <Th>Provider</Th>
              <Th>Status</Th>
              <Th>Resale</Th>
              <Th>Platform key</Th>
              <Th right>Routes</Th>
              <Th />
            </>
          }
        >
          {(providers.data ?? []).map((p) => (
            <tr key={p.id}>
              <Td>
                <div className="font-medium">
                  {p.name} {p.kind === 'miner' && <Badge variant="muted">miner</Badge>}
                </div>
                <div className="font-mono text-xs text-muted-foreground">
                  {p.slug} · {p.adapter}
                </div>
                <div className="max-w-80 truncate font-mono text-[11px] text-muted-foreground/70">
                  {p.baseUrl}
                </div>
              </Td>
              <Td>
                <select
                  aria-label={`Status of ${p.slug}`}
                  className={selectClass}
                  value={p.status}
                  onChange={(e) => {
                    update.mutate({
                      slug: p.slug,
                      body: { status: e.target.value },
                    });
                  }}
                >
                  <option value="active">active</option>
                  <option value="paused">paused</option>
                  <option value="suspended">suspended</option>
                </select>
              </Td>
              <Td>
                <Switch
                  aria-label={`Resale for ${p.slug}`}
                  checked={p.resaleAllowed}
                  onCheckedChange={(v) => {
                    if (
                      v &&
                      !window.confirm(
                        `Allow reselling ${p.name} with Erica CFO Labs' platform key? Confirm you have reviewed their terms.`,
                      )
                    )
                      return;
                    update.mutate({ slug: p.slug, body: { resaleAllowed: v } });
                  }}
                />
              </Td>
              <Td mono muted>
                {p.platformKeyLast4 ? `…${p.platformKeyLast4}` : '—'}
              </Td>
              <Td right mono>
                {p.routes}
              </Td>
              <Td right>
                <div className="flex justify-end gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setKeyFor(p);
                    }}
                  >
                    <KeyRoundIcon /> Key
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditing(p);
                    }}
                  >
                    Edit
                  </Button>
                </div>
              </Td>
            </tr>
          ))}
        </DataTable>
      </AdminGate>
      {editing && (
        <EditDialog
          p={editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      {keyFor && (
        <KeyDialog
          p={keyFor}
          onClose={() => {
            setKeyFor(null);
          }}
        />
      )}
      {creating && (
        <CreateDialog
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
    </>
  );
}
