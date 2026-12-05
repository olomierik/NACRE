import type { Metadata } from 'next';
import { SiteFooter } from '@/components/marketing/site-footer';
import { SiteHeader } from '@/components/marketing/site-header';
import { PoolStatsView } from './pool-stats';

export const metadata: Metadata = {
  title: 'Mining pool',
  description: 'Mine Pearl together with other GPU owners and get paid in every block found.',
};

export default function Page() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-6 py-16">
        <h1 className="text-4xl font-semibold tracking-[-0.03em]">Mining pool</h1>
        <p className="mt-4 max-w-2xl text-muted-foreground">
          Solo mining pays nothing until your GPU finds a whole block. In the Erica CFO Labs pool,
          your miner sends shares (easier proofs of the same work), and every block the pool finds
          is split among the miners by the work they sent recently. Payouts are written into the
          block itself, so the pool never holds your PRL.
        </p>
        <PoolStatsView />
      </main>
      <SiteFooter />
    </>
  );
}
