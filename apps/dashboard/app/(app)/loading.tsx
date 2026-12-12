import { PageSkeleton } from '@/components/page-skeleton';

/** Prefetched with every link, so a click answers at once instead of waiting for the server. */
export default function Loading() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <PageSkeleton />
    </main>
  );
}
