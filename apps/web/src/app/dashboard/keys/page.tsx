'use client';

import { AlertTriangleIcon, KeyRoundIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { CopyButton } from '@/components/copy-button';
import { PageHeader } from '@/components/dashboard/page-header';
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
import { Input } from '@/components/ui/input';
import { useApiKeys, useCreateApiKey, useRevokeApiKey } from '@/lib/queries';
import type { ApiKeyDto } from '@/lib/types';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : '—');

function CreateKeyDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const create = useCreateApiKey();
  const [name, setName] = useState('');
  const [secret, setSecret] = useState<string | null>(null);

  function close(o: boolean) {
    onOpenChange(o);
    if (!o) {
      // Drop the secret from memory as soon as the dialog closes.
      setSecret(null);
      setName('');
      create.reset();
    }
  }

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    create.mutate(name, {
      onSuccess: (r) => {
        setSecret(r.secret);
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        showClose={!secret}
        onInteractOutside={(e) => {
          if (secret) e.preventDefault();
        }}
      >
        {secret ? (
          <>
            <DialogHeader>
              <DialogTitle>Copy your new key</DialogTitle>
              <DialogDescription>
                Store it somewhere safe, like your secrets manager or a <code>.env</code> file.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/30 p-3">
              <code className="flex-1 font-mono text-sm break-all" data-testid="new-api-key">
                {secret}
              </code>
              <CopyButton value={secret} />
            </div>
            <div className="flex gap-2.5 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              You won’t be able to see this key again. If you lose it, revoke it and create a new
              one.
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button>I’ve saved my key</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={onSubmit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Create API key</DialogTitle>
              <DialogDescription>
                Name it after where it will be used, e.g. “production” or “ci”.
              </DialogDescription>
            </DialogHeader>
            {create.error && <FormAlert>{create.error.message}</FormAlert>}
            <Input
              aria-label="Key name"
              placeholder="production"
              maxLength={64}
              required
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" variant="nacre" disabled={create.isPending || !name.trim()}>
                {create.isPending && <Loader2Icon className="animate-spin" />} Create key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RevokeButton({ apiKey }: { apiKey: ApiKeyDto }) {
  const revoke = useRevokeApiKey();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-muted-foreground hover:text-destructive"
        onClick={() => {
          setOpen(true);
        }}
      >
        Revoke
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke “{apiKey.name}”?</DialogTitle>
            <DialogDescription>
              Requests using <code className="font-mono">{apiKey.prefix}…</code> will be rejected
              immediately. This can’t be undone.
            </DialogDescription>
          </DialogHeader>
          {revoke.error && <FormAlert>{revoke.error.message}</FormAlert>}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={revoke.isPending}
              onClick={() => {
                revoke.mutate(apiKey.id, {
                  onSuccess: () => {
                    setOpen(false);
                  },
                });
              }}
            >
              {revoke.isPending && <Loader2Icon className="animate-spin" />} Revoke key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function KeysPage() {
  const keys = useApiKeys();
  const [creating, setCreating] = useState(false);
  const list = keys.data ?? [];

  return (
    <>
      <PageHeader
        title="API keys"
        description="Keys authenticate requests to the Erica CFO Labs API. Treat them like passwords."
        action={
          <Button
            variant="nacre"
            onClick={() => {
              setCreating(true);
            }}
          >
            <PlusIcon /> Create key
          </Button>
        }
      />
      <CreateKeyDialog open={creating} onOpenChange={setCreating} />

      {keys.isError && <FormAlert>{keys.error.message}</FormAlert>}

      {keys.isPending ? (
        <div className="flex justify-center py-16 text-muted-foreground">
          <Loader2Icon className="size-5 animate-spin" aria-label="Loading keys" />
        </div>
      ) : list.length === 0 ? (
        <Card className="flex flex-col items-center px-6 py-16 text-center">
          <div className="mb-4 flex size-11 items-center justify-center rounded-full border border-white/10 bg-white/[0.04]">
            <KeyRoundIcon className="size-5 text-nacre-lilac" aria-hidden />
          </div>
          <h2 className="font-semibold">No API keys yet</h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            Create a key, then use it as the <code className="font-mono">api_key</code> in any
            OpenAI-compatible SDK.
          </p>
          <Button
            className="mt-6"
            variant="nacre"
            onClick={() => {
              setCreating(true);
            }}
          >
            <PlusIcon /> Create your first key
          </Button>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-sm">
            <thead className="border-b border-white/[0.06] text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-5 py-3 font-medium">Key</th>
                <th className="px-5 py-3 font-medium">Created</th>
                <th className="px-5 py-3 font-medium">Last used</th>
                <th className="px-5 py-3 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {list.map((k) => (
                <tr key={k.id} className={k.revokedAt ? 'text-muted-foreground' : ''}>
                  <td className="px-5 py-3.5 font-medium">{k.name}</td>
                  <td className="px-5 py-3.5 font-mono text-xs">{k.prefix}…</td>
                  <td className="px-5 py-3.5">{fmt(k.createdAt)}</td>
                  <td className="px-5 py-3.5">{k.lastUsedAt ? fmt(k.lastUsedAt) : 'Never'}</td>
                  <td className="px-5 py-3.5 text-right">
                    {k.revokedAt ? (
                      <Badge variant="muted">Revoked {fmt(k.revokedAt)}</Badge>
                    ) : (
                      <RevokeButton apiKey={k} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
