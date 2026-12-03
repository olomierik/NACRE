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

export function AddEndpointDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const models = useMinableModels(open);
  const add = useAddEndpoint();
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
      add.reset();
    }
  }

  function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    add.mutate(
      { url: url.trim(), modelSlug: chosen },
      {
        onSuccess: (r) => {
          setSecret({ apiKey: r.apiKey, command: r.command });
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
                Start (or restart) your miner with this key, then press “Run checks”.
              </DialogDescription>
            </DialogHeader>
            <SecretPanel secret={secret} />
            <DialogFooter>
              <DialogClose asChild>
                <Button>I’ve saved the key</Button>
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
                No model is open to miners yet. Nacre adds them as Pearl publishes minable models.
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
                    HTTPS on a public address, with no path (Nacre adds <code>/v1</code>). Put a TLS
                    proxy such as Caddy in front of port 8000.
                  </p>
                </div>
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
                disabled={add.isPending || !url.trim() || !chosen}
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
