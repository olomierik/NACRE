'use client';

import {
  CheckCircle2Icon,
  Loader2Icon,
  LockKeyholeIcon,
  PlugZapIcon,
  XCircleIcon,
} from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { Switch } from '@/components/ui/switch';
import {
  useDeleteProviderKey,
  useProviderKeys,
  useProviders,
  useRoutingSettings,
  useSaveProviderKey,
  useTestProviderKey,
  useUpdateRoutingSettings,
} from '@/lib/queries';
import type { ByokPolicy, ProviderDto, ProviderKeyDto } from '@/lib/types';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function KeyDialog({
  provider,
  existing,
  open,
  onOpenChange,
}: {
  provider: ProviderDto;
  existing: ProviderKeyDto | undefined;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const save = useSaveProviderKey();
  const [apiKey, setApiKey] = useState('');

  function close(o: boolean) {
    onOpenChange(o);
    if (!o) {
      // Drop the key from memory as soon as the dialog closes.
      setApiKey('');
      save.reset();
    }
  }

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    save.mutate(
      { slug: provider.slug, apiKey: apiKey.trim() },
      {
        onSuccess: () => {
          close(false);
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {existing ? `Replace your ${provider.name} key` : `Add your ${provider.name} key`}
            </DialogTitle>
            <DialogDescription>
              We check the key with {provider.name} before saving it, then store it encrypted. You
              won’t be able to see it again — only its last four characters.
            </DialogDescription>
          </DialogHeader>
          {save.error && <FormAlert>{save.error.message}</FormAlert>}
          <Input
            type="password"
            aria-label={`${provider.name} API key`}
            placeholder="Paste your API key"
            autoComplete="off"
            spellCheck={false}
            required
            autoFocus
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
            }}
            className="font-mono"
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              variant="nacre"
              disabled={save.isPending || apiKey.trim().length < 8}
            >
              {save.isPending && <Loader2Icon className="animate-spin" />} Verify and save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProviderRow({
  provider,
  saved,
}: {
  provider: ProviderDto;
  saved: ProviderKeyDto | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const test = useTestProviderKey();
  const remove = useDeleteProviderKey();

  return (
    <li className="flex flex-wrap items-center gap-4 px-5 py-4">
      <div className="min-w-48 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-medium">{provider.name}</span>
          {!provider.resaleAllowed && <Badge variant="soon">Own key required</Badge>}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {saved
            ? `Checked ${saved.lastCheckedAt ? dateFmt.format(new Date(saved.lastCheckedAt)) : 'never'}`
            : provider.resaleAllowed
              ? 'Uses Erica CFO Labs’ key and your credits unless you add your own.'
              : 'Only available with your own key.'}
        </p>
      </div>

      <div className="flex min-w-40 items-center gap-2 text-sm">
        {!saved ? (
          <span className="text-muted-foreground">Not set</span>
        ) : saved.status === 'valid' ? (
          <>
            <CheckCircle2Icon className="size-4 text-success" aria-hidden />
            <span className="font-mono text-xs">…{saved.last4}</span>
          </>
        ) : (
          <>
            <XCircleIcon className="size-4 text-destructive" aria-hidden />
            <span className="text-destructive">Rejected</span>
            <span className="font-mono text-xs text-muted-foreground">…{saved.last4}</span>
          </>
        )}
      </div>

      <div className="flex gap-1">
        {saved && (
          <Button
            variant="ghost"
            size="sm"
            disabled={test.isPending}
            onClick={() => {
              test.mutate(provider.slug);
            }}
          >
            {test.isPending && <Loader2Icon className="animate-spin" />} Test
          </Button>
        )}
        <Button
          variant={saved ? 'ghost' : 'outline'}
          size="sm"
          onClick={() => {
            setEditing(true);
          }}
        >
          {saved ? 'Replace' : 'Add key'}
        </Button>
        {saved && (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive"
            onClick={() => {
              setConfirmDelete(true);
            }}
          >
            Remove
          </Button>
        )}
      </div>

      {(test.error ??
        (saved?.status === 'invalid'
          ? { message: saved.lastError ?? 'The provider rejected this key.' }
          : null)) && (
        <p className="w-full text-xs text-destructive">{test.error?.message ?? saved?.lastError}</p>
      )}

      <KeyDialog provider={provider} existing={saved} open={editing} onOpenChange={setEditing} />
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove your {provider.name} key?</DialogTitle>
            <DialogDescription>
              {provider.resaleAllowed
                ? `Requests to ${provider.name} models will use Erica CFO Labs’ key and your credits, if your routing policy allows it.`
                : `${provider.name} models will stop working for your account until you add a key again.`}
            </DialogDescription>
          </DialogHeader>
          {remove.error && <FormAlert>{remove.error.message}</FormAlert>}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                remove.mutate(provider.slug, {
                  onSuccess: () => {
                    setConfirmDelete(false);
                  },
                });
              }}
            >
              {remove.isPending && <Loader2Icon className="animate-spin" />} Remove key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

const POLICIES: { value: ByokPolicy; title: string; body: string }[] = [
  {
    value: 'byok_first',
    title: 'Your keys first',
    body: 'Use your key for a provider when you have one; otherwise Erica CFO Labs’ key and your credits.',
  },
  {
    value: 'byok_only',
    title: 'Only your keys',
    body: 'Never use Erica CFO Labs’ keys. Models without your key are unavailable.',
  },
  {
    value: 'platform_only',
    title: 'Only Erica CFO Labs’ keys',
    body: 'Ignore saved keys and bill everything to your Erica CFO Labs credits.',
  },
];

function RoutingCard() {
  const settings = useRoutingSettings();
  const update = useUpdateRoutingSettings();
  const s = settings.data;

  return (
    <Card>
      <CardContent>
        <h2 className="font-semibold tracking-tight">Routing policy</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Decide when Erica CFO Labs may use its own keys for your requests.
        </p>
        {update.error && (
          <div className="mt-4">
            <FormAlert>{update.error.message}</FormAlert>
          </div>
        )}
        {!s ? (
          <Loader2Icon
            className="mt-6 size-5 animate-spin text-muted-foreground"
            aria-label="Loading settings"
          />
        ) : (
          <>
            <fieldset className="mt-5 grid gap-3 md:grid-cols-3">
              <legend className="sr-only">Key policy</legend>
              {POLICIES.map((p) => (
                <label
                  key={p.value}
                  className={`cursor-pointer rounded-lg border p-4 transition ${
                    s.byokPolicy === p.value
                      ? 'border-nacre bg-white/[0.03]'
                      : 'border-white/[0.08] hover:border-white/[0.16]'
                  }`}
                >
                  <input
                    type="radio"
                    name="byokPolicy"
                    value={p.value}
                    checked={s.byokPolicy === p.value}
                    onChange={() => {
                      update.mutate({ byokPolicy: p.value });
                    }}
                    className="sr-only"
                  />
                  <span className="text-sm font-medium">{p.title}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{p.body}</span>
                </label>
              ))}
            </fieldset>
            <div className="mt-6 space-y-4 border-t border-white/[0.06] pt-5">
              <div className="flex items-start justify-between gap-6">
                <div>
                  <label htmlFor="platform-fallback" className="text-sm font-medium">
                    Fall back to Erica CFO Labs’ keys
                  </label>
                  <p id="platform-fallback-help" className="mt-1 text-xs text-muted-foreground">
                    If your own key fails or is rejected, retry on a Erica CFO Labs key and bill
                    your credits. Off by default — we never switch you to paid usage silently.
                  </p>
                </div>
                <Switch
                  id="platform-fallback"
                  aria-describedby="platform-fallback-help"
                  checked={s.allowPlatformFallback}
                  disabled={update.isPending}
                  onCheckedChange={(v) => {
                    update.mutate({ allowPlatformFallback: v });
                  }}
                />
              </div>
              <div className="flex items-start justify-between gap-6">
                <div>
                  <label htmlFor="model-fallback" className="text-sm font-medium">
                    Allow equivalent-model fallback
                  </label>
                  <p id="model-fallback-help" className="mt-1 text-xs text-muted-foreground">
                    If every provider for the model you named fails, try an equivalent model from
                    the same group. Aliases like auto-cheap always do this.
                  </p>
                </div>
                <Switch
                  id="model-fallback"
                  aria-describedby="model-fallback-help"
                  checked={s.allowModelFallback}
                  disabled={update.isPending}
                  onCheckedChange={(v) => {
                    update.mutate({ allowModelFallback: v });
                  }}
                />
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function ProviderKeysPage() {
  const providers = useProviders();
  const keys = useProviderKeys();
  const byProvider = new Map((keys.data ?? []).map((k) => [k.provider.slug, k]));

  return (
    <>
      <PageHeader
        title="Provider keys"
        description="Use your own Anthropic, OpenAI, Google or other provider keys. The provider bills you directly for tokens; Erica CFO Labs adds routing, fallback and one dashboard, with no markup on tokens."
      />

      <div className="mb-6 flex gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-sm text-muted-foreground">
        <LockKeyholeIcon className="mt-0.5 size-4 shrink-0 text-nacre-aqua" aria-hidden />
        <p>
          Keys are checked with the provider, then encrypted at rest (AES-256-GCM envelope
          encryption) and decrypted only in memory for your requests. They are never shown again or
          written to logs — you’ll only ever see the last four characters.
        </p>
      </div>

      {(providers.error ?? keys.error) && (
        <FormAlert>{(providers.error ?? keys.error)?.message}</FormAlert>
      )}

      <Card className="mb-8 overflow-hidden">
        {providers.isPending || keys.isPending ? (
          <div className="flex justify-center py-14 text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin" aria-label="Loading providers" />
          </div>
        ) : (providers.data ?? []).length === 0 ? (
          <div className="flex flex-col items-center px-6 py-14 text-center">
            <PlugZapIcon className="mb-3 size-6 text-nacre-lilac" aria-hidden />
            <p className="text-sm text-muted-foreground">No providers are configured yet.</p>
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.05]">
            {(providers.data ?? []).map((p) => (
              <ProviderRow key={p.slug} provider={p} saved={byProvider.get(p.slug)} />
            ))}
          </ul>
        )}
      </Card>

      <RoutingCard />
    </>
  );
}
