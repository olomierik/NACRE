import { PageSkeleton } from '@/components/page-skeleton';

/** Prefetched with every link, so a click answers at once instead of waiting for the server. */
export default function Loading() {
  return (
    <main className="wrap min-h-[70vh] py-16">
      <PageSkeleton />
    </main>
  );
}
