'use client';

import { Loader2Icon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { selectClass } from '@/components/admin/admin-bits';
import { FormAlert } from '@/components/auth/form-bits';
import { Button } from '@/components/ui/button';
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
import { Label } from '@/components/ui/label';
import { type EndpointSecret, useAddEndpoint, useMinableModels } from '@/lib/miner';
import { SecretPanel } from './secret-panel';

const CONNECTIONS = [
  {
    value: 'agent',
    title: 'Erica CFO Labs agent (recommended)',
    description:
      'One command on the GPU box sets up Pearl’s node, the miner and the agent. No open ports, no TLS setup; updates itself.',
  },
  {
    value: 'https',
    title: 'My own HTTPS endpoint',
    description:
      'You run Pearl’s vLLM miner yourself behind a public HTTPS address, and Erica CFO Labs calls it with an endpoint key.',
  },
] as const;

export function AddEndpointDialog({
  open,
  onOpenChange,
  hasPayoutAddress,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  hasPayoutAddress: boolean;
}) {
  const models = useMinableModels(open);
  const add = useAddEndpoint();
  const [connection, setConnection] = useState<'agent' | 'https'>('agent');
  const [url, setUrl] = useState('');
  const [modelSlug, setModelSlug] = useState('');
  const [secret, setSecret] = useState<EndpointSecret | null>(null);
  const list = models.data ?? [];
  const chosen = modelSlug || list[0]?.slug || '';

  function close(o: boolean) {
    onOpenChange(o);
    if (!o) {
      // Drop the key from memory as soon as the dialog closes.
      setSecret(null);
      setUrl('');
      setModelSlug('');
      setConnection('agent');
      add.reset();
    }
  }

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    add.mutate(
      connection === 'agent'
        ? { connection, modelSlug: chosen }
        : { connection, url: url.trim(), modelSlug: chosen },
      {
        onSuccess: (r) => {
          setSecret(r);
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="sm:max-w-2xl"
        showClose={!secret}
        onInteractOutside={(e) => {
          if (secret) e.preventDefault();
        }}
      >
        {secret ? (
          <>
            <DialogHeader>
              <DialogTitle>Endpoint added</DialogTitle>
              <DialogDescription>
                {secret.kind === 'agent'
                  ? 'Run the command on your GPU box. Erica CFO Labs runs the checks on its own once the model is loaded.'
                  : 'Start (or restart) your miner with this key, then press “Run checks”.'}
              </DialogDescription>
            </DialogHeader>
            <SecretPanel secret={secret} />
            <DialogFooter>
              <DialogClose asChild>
                <Button>
                  {secret.kind === 'agent' ? 'I’ve copied the command' : 'I’ve saved the key'}
                </Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={onSubmit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Add a GPU endpoint</DialogTitle>
              <DialogDescription>
                One endpoint is one running Pearl vLLM miner, serving one model.
              </DialogDescription>
            </DialogHeader>
            {models.error && <FormAlert>{models.error.message}</FormAlert>}
            {add.error && <FormAlert>{add.error.message}</FormAlert>}
            {models.isSuccess && list.length === 0 ? (
              <FormAlert>
                No model is open to miners yet. Erica CFO Labs adds them as Pearl publishes minable
                models.
              </FormAlert>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="ep-model">Model</Label>
                  <select
                    id="ep-model"
                    className={selectClass}
                    value={chosen}
                    disabled={models.isPending}
                    onChange={(e) => {
                      setModelSlug(e.target.value);
                    }}
                  >
                    {list.map((m) => (
                      <option key={m.slug} value={m.slug}>
                        {m.displayName} ({m.servedAs})
                      </option>
                    ))}
                  </select>
                </div>
                <fieldset className="grid gap-2">
                  <legend className="mb-1.5 text-sm font-medium">
                    How Erica CFO Labs reaches the GPU
                  </legend>
                  {CONNECTIONS.map((c) => (
                    <label
                      key={c.value}
                      className={`cursor-pointer rounded-lg border p-3 transition ${
                        connection === c.value
                          ? 'border-nacre bg-white/[0.03]'
                          : 'border-white/[0.08] hover:border-white/[0.16]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="ep-connection"
                        value={c.value}
                        className="sr-only"
                        checked={connection === c.value}
                        onChange={() => {
                          setConnection(c.value);
                        }}
                      />
                      <span className="block text-sm font-medium">{c.title}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {c.description}
                      </span>
                    </label>
                  ))}
                </fieldset>
                {connection === 'agent' && !hasPayoutAddress && (
                  <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
                    Set a payout address on this page first. The installer sends block rewards to it
                    (or pass <code>NACRE_REWARD_ADDRESS</code> to the installer).
                  </p>
                )}
                {connection === 'https' && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="ep-url">Public URL of your vLLM server</Label>
                    <Input
                      id="ep-url"
                      className="font-mono"
                      placeholder="https://gpu1.example.com"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      required
                      maxLength={500}
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value);
                      }}
                    />
                    <p className="text-xs text-muted-foreground">
                      HTTPS on a public address, with no path (Erica CFO Labs adds <code>/v1</code>
                      ). Put a TLS proxy such as Caddy in front of port 8000.
                    </p>
                  </div>
                )}
              </>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancel
                </Button>
              </DialogClose>
              <Button
                type="submit"
                variant="nacre"
                disabled={add.isPending || !chosen || (connection === 'https' && !url.trim())}
              >
                {add.isPending && <Loader2Icon className="animate-spin" />} Add endpoint
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
