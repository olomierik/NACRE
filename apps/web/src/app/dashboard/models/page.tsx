'use client';

import { BoxesIcon, MessageSquareCodeIcon, SearchIcon } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { FormAlert } from '@/components/auth/form-bits';
import { CopyButton } from '@/components/copy-button';
import { PageHeader } from '@/components/dashboard/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { formatContext } from '@/lib/format';
import { formatMicros } from '@/lib/money';
import { useCatalog } from '@/lib/queries';
import type { CatalogModel } from '@/lib/types';

function Access({ model }: { model: CatalogModel }) {
  if (model.availableToYou) {
    const viaYourKey = model.providers.some((p) => p.usable && p.yourKey === 'valid');
    return <Badge variant="live">{viaYourKey ? 'Ready · your key' : 'Ready'}</Badge>;
  }
  if (model.byokOnly) return <Badge variant="soon">Needs your key</Badge>;
  return <Badge variant="muted">Not available</Badge>;
}

export default function ModelsPage() {
  const catalog = useCatalog();
  const [query, setQuery] = useState('');
  const [onlyUsable, setOnlyUsable] = useState(false);

  const models = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (catalog.data?.data ?? []).filter(
      (m) =>
        (!onlyUsable || m.availableToYou) &&
        (!q || `${m.id} ${m.displayName} ${m.vendor}`.toLowerCase().includes(q)),
    );
  }, [catalog.data, query, onlyUsable]);

  return (
    <>
      <PageHeader
        title="Models"
        description="Every model you can call, with our price per million tokens. Use the id as the model parameter."
        action={
          <Button asChild variant="outline">
            <Link href="/dashboard/playground">
              <MessageSquareCodeIcon /> Try in playground
            </Link>
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-4">
        <div className="relative w-full max-w-xs">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search models"
            placeholder="Search models"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            className="pl-9"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch
            checked={onlyUsable}
            onCheckedChange={setOnlyUsable}
            aria-label="Only models I can use"
          />
          Only models I can use
        </label>
      </div>

      {catalog.error && <FormAlert>{catalog.error.message}</FormAlert>}

      <Card className="overflow-hidden">
        {catalog.isPending ? (
          <p className="px-5 py-8 text-sm text-muted-foreground">Loading…</p>
        ) : models.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
            <BoxesIcon className="size-6 text-muted-foreground/60" />
            <p className="text-sm text-muted-foreground">No models match.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr className="border-b border-white/8">
                  <th className="px-5 py-2.5 font-medium">Model</th>
                  <th className="px-5 py-2.5 text-right font-medium">Input / 1M</th>
                  <th className="px-5 py-2.5 text-right font-medium">Output / 1M</th>
                  <th className="px-5 py-2.5 text-right font-medium">Context</th>
                  <th className="px-5 py-2.5 font-medium">Supports</th>
                  <th className="px-5 py-2.5 font-medium">Access</th>
                </tr>
              </thead>
              <tbody>
                {models.map((m) => (
                  <tr key={m.id} className="border-b border-white/[0.04] align-top last:border-0">
                    <td className="px-5 py-3">
                      <div className="font-medium">{m.displayName}</div>
                      <div className="mt-0.5 flex items-center gap-1 font-mono text-xs text-muted-foreground">
                        {m.id}
                        <CopyButton
                          value={m.id}
                          label={`Copy ${m.id}`}
                          iconOnly
                          className="px-1 py-0.5"
                        />
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground/70">
                        via {m.providers.map((p) => p.name).join(', ')}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-right font-mono whitespace-nowrap">
                      {formatMicros(m.inputPriceMicrosPer1M)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono whitespace-nowrap">
                      {formatMicros(m.outputPriceMicrosPer1M)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono whitespace-nowrap text-muted-foreground">
                      {formatContext(m.contextLength)}
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap gap-1">
                        {m.capabilities.tools && <Badge variant="muted">Tools</Badge>}
                        {m.capabilities.vision && <Badge variant="muted">Images</Badge>}
                        {m.capabilities.jsonMode && <Badge variant="muted">JSON</Badge>}
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <Access model={m} />
                      {m.byokOnly && !m.availableToYou && (
                        <Link
                          href="/dashboard/provider-keys"
                          className="mt-1.5 block text-xs text-muted-foreground hover:text-foreground hover:underline"
                        >
                          Add a key
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">
        Requests on your own provider keys are billed by that provider; Erica CFO Labs charges only
        its platform fee for them. Prices are in US dollars.
      </p>

      {(catalog.data?.aliases.length ?? 0) > 0 && (
        <div className="mt-8">
          <h2 className="font-semibold tracking-tight">Routing aliases</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Use an alias as the model and Erica CFO Labs picks the best available model from its
            group, falling back to the next one if a provider fails.
          </p>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {catalog.data?.aliases.map((a) => (
              <Card key={a.id} className="p-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm">{a.id}</span>
                  <CopyButton
                    value={a.id}
                    label={`Copy ${a.id}`}
                    iconOnly
                    className="px-1 py-0.5"
                  />
                </div>
                <p className="mt-2 font-mono text-xs leading-5 text-muted-foreground">
                  {a.models.join(' → ')}
                </p>
              </Card>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
