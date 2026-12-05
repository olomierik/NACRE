'use client';

import { Loader2Icon } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { Field, FormAlert } from '@/components/auth/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type MinerEndpoint, useDelist, useSetListing } from '@/lib/miner';
import { FeePanel } from './fee-panel';

/**
 * GPU marketplace listing for one endpoint (M18): the owner's price per 1M tokens, capped
 * at the model's list price. Endpoints get traffic only while listed.
 */
export function ListingPanel({ ep }: { ep: MinerEndpoint }) {
  const listing = ep.listing?.status === 'listed' ? ep.listing : null;
  const setListing = useSetListing();
  const delist = useDelist();
  const [editing, setEditing] = useState(false);
  const [priceIn, setPriceIn] = useState(listing?.priceIn ?? ep.model?.listPriceIn ?? '');
  const [priceOut, setPriceOut] = useState(listing?.priceOut ?? ep.model?.listPriceOut ?? '');

  if (!ep.model || ep.status === 'suspended') return null;
  const model = ep.model;

  function submit(e: SubmitEvent) {
    e.preventDefault();
    setListing.mutate(
      { id: ep.id, priceIn: priceIn.trim(), priceOut: priceOut.trim() },
      {
        onSuccess: () => {
          setEditing(false);
        },
      },
    );
  }

  const showForm = editing || !listing;
  return (
    <div className="mt-4 rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm font-medium">Marketplace</p>
          {listing ? (
            <Badge variant="live">Listed</Badge>
          ) : (
            <Badge variant="soon">Not listed</Badge>
          )}
        </div>
        {listing && !editing && (
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setPriceIn(listing.priceIn);
                setPriceOut(listing.priceOut);
                setEditing(true);
              }}
            >
              Change price
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={delist.isPending}
              onClick={() => {
                delist.mutate(ep.id);
              }}
            >
              {delist.isPending && <Loader2Icon className="animate-spin" />} Delist
            </Button>
          </div>
        )}
      </div>

      {listing && !editing && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Your price · input</dt>
            <dd className="font-mono">${listing.priceIn}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Your price · output</dt>
            <dd className="font-mono">${listing.priceOut}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">You keep · input</dt>
            <dd className="font-mono">${listing.earnIn}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">You keep · output</dt>
            <dd className="font-mono">${listing.earnOut}</dd>
          </div>
        </dl>
      )}

      {showForm && (
        <form onSubmit={submit} className="mt-3 grid gap-3">
          <p className="text-sm text-muted-foreground">
            {listing
              ? 'Set a new price per 1M tokens.'
              : 'This endpoint gets no traffic until you list it. Set your price per 1M tokens.'}{' '}
            The most you can ask is the model&apos;s list price (${model.listPriceIn} input, $
            {model.listPriceOut} output). Cheaper listings get more requests. You keep 80% after the
            15% network fee and 5% marketplace commission.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`price-in-${ep.id}`} label="Input price (USD per 1M tokens)">
              <Input
                id={`price-in-${ep.id}`}
                inputMode="decimal"
                className="font-mono"
                value={priceIn}
                onChange={(e) => {
                  setPriceIn(e.target.value);
                }}
                required
              />
            </Field>
            <Field id={`price-out-${ep.id}`} label="Output price (USD per 1M tokens)">
              <Input
                id={`price-out-${ep.id}`}
                inputMode="decimal"
                className="font-mono"
                value={priceOut}
                onChange={(e) => {
                  setPriceOut(e.target.value);
                }}
                required
              />
            </Field>
          </div>
          {setListing.error && <FormAlert>{setListing.error.message}</FormAlert>}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={setListing.isPending}>
              {setListing.isPending && <Loader2Icon className="animate-spin" />}
              {listing ? 'Save price' : 'List on the marketplace'}
            </Button>
            {editing && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditing(false);
                  setListing.reset();
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
      {listing && <FeePanel endpointId={ep.id} />}
      {delist.error && (
        <div className="mt-3">
          <FormAlert>{delist.error.message}</FormAlert>
        </div>
      )}
    </div>
  );
}
