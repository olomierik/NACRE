import { CheckIcon, XIcon } from 'lucide-react';

/** Illustrative: a request falls back to the next provider before the first token. */
export function RoutingDiagram() {
  const rows = [
    { name: 'Provider A', state: 'fail' as const, note: 'timeout before first token' },
    { name: 'Provider B', state: 'ok' as const, note: 'streaming' },
    { name: 'Provider C', state: 'idle' as const, note: 'standby' },
  ];
  return (
    <div
      className="relative font-mono text-xs"
      role="img"
      aria-label="Diagram: a request is routed to provider A, which times out, so Erica CFO Labs retries on provider B, which streams the response."
    >
      <div className="mb-3 flex items-center gap-2">
        <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1">
          POST /v1/chat/completions
        </span>
        <span className="text-muted-foreground">→</span>
        <span className="rounded-md border-nacre px-2 py-1">router</span>
      </div>
      <ul className="space-y-1.5 border-l border-dashed border-white/15 pl-4">
        {rows.map((r) => (
          <li key={r.name} className="flex items-center gap-2">
            <span
              className={
                r.state === 'fail'
                  ? 'flex size-4 items-center justify-center rounded-full bg-destructive/15 text-destructive'
                  : r.state === 'ok'
                    ? 'flex size-4 items-center justify-center rounded-full bg-success/15 text-success'
                    : 'flex size-4 items-center justify-center rounded-full bg-white/5 text-muted-foreground'
              }
              aria-hidden
            >
              {r.state === 'fail' ? (
                <XIcon className="size-3" />
              ) : r.state === 'ok' ? (
                <CheckIcon className="size-3" />
              ) : (
                '·'
              )}
            </span>
            <span className={r.state === 'idle' ? 'text-muted-foreground' : ''}>{r.name}</span>
            <span className="text-muted-foreground/70">— {r.note}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
