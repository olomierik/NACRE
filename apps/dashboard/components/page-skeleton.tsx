/** What a click shows at once, while the server prepares the page. */
export function PageSkeleton() {
  return (
    <div role="status" className="animate-pulse space-y-6">
      <span className="sr-only">Loading…</span>
      <div className="space-y-3">
        <div className="h-7 w-56 rounded-md bg-white/[0.08]" />
        <div className="h-4 w-full max-w-md rounded-md bg-white/[0.05]" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-24 rounded-lg border bg-white/[0.03]" />
        ))}
      </div>
      <div className="h-72 rounded-lg border bg-white/[0.03]" />
    </div>
  );
}
