'use client';

import { AlertTriangleIcon } from 'lucide-react';
import { CopyButton } from '@/components/copy-button';
import type { EndpointSecret } from '@/lib/miner';

/** Shows an endpoint key and its launch command once. The caller drops them on close. */
export function SecretPanel({ secret }: { secret: EndpointSecret }) {
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <p className="text-sm font-medium">Endpoint key</p>
        <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/30 p-3">
          <code className="flex-1 font-mono text-sm break-all" data-testid="endpoint-key">
            {secret.apiKey}
          </code>
          <CopyButton value={secret.apiKey} />
        </div>
      </div>
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">Start your miner with it</p>
          <CopyButton value={secret.command} label="Copy command" />
        </div>
        <pre className="overflow-x-auto rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs leading-relaxed">
          {secret.command}
        </pre>
        <p className="text-xs text-muted-foreground">
          This is the command from Pearl’s vLLM miner README, with your key added. Nacre sends the
          key with every request, so only Nacre can use your GPU through this endpoint.
        </p>
      </div>
      <div className="flex gap-2.5 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        You won’t see this key again. If you lose it, rotate the key and restart your miner.
      </div>
    </div>
  );
}
