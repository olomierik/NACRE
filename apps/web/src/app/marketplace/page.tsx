import type { Metadata } from 'next';
import { SiteFooter } from '@/components/marketing/site-footer';
import { SiteHeader } from '@/components/marketing/site-header';
import { MarketplaceTable } from './marketplace-table';

export const metadata: Metadata = {
  title: 'GPU marketplace',
  description: 'GPUs serving open models through Erica CFO Labs, at prices their owners set.',
};

export default function Page() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-6 py-16">
        <h1 className="text-4xl font-semibold tracking-[-0.03em]">GPU marketplace</h1>
        <p className="mt-4 max-w-2xl text-muted-foreground">
          Independent GPU owners serve open models through Erica CFO Labs at a price they set, never
          above the model&apos;s list price. You don&apos;t pick a GPU: send requests to the API as
          usual and we route them to healthy, trusted listings, preferring cheaper ones. You pay the
          price of the listing that served each request.
        </p>
        <MarketplaceTable />
        <section className="mt-16 grid gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-6">
          <h2 className="text-lg font-semibold">List your GPU</h2>
          <p className="text-sm text-muted-foreground">
            Run the Erica CFO Labs agent on your GPU box, pass the automatic checks, and set your
            price in the miner console. You keep 80% of your price (15% network fee, 5% marketplace
            commission). Every listing is spot-checked with known-answer prompts and suspended if it
            serves the wrong model.
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
