import type { Metadata } from 'next';
import { SiteFooter } from '@/components/marketing/site-footer';
import { SiteHeader } from '@/components/marketing/site-header';

export const metadata: Metadata = { title: 'Terms of service' };

export default function Page() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-6 py-20">
        <h1 className="text-4xl font-semibold tracking-tight">Terms of service</h1>
        <p className="mt-6 text-muted-foreground">
          This document is being finalised with our lawyers and will be published here before public
          launch. Questions in the meantime? Contact the Erica CFO Labs team.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
