'use client';

import { AlertTriangleIcon } from 'lucide-react';
import { CopyButton } from '@/components/copy-button';
import type { EndpointSecret } from '@/lib/miner';

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-2.5 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
      <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
      {children}
    </div>
  );
}

function CommandBlock({ command, label }: { command: string; label: string }) {
  return (
    <>
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{label}</p>
        <CopyButton value={command} label="Copy command" />
      </div>
      <pre
        className="overflow-x-auto rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs leading-relaxed"
        data-testid="endpoint-command"
      >
        {command}
      </pre>
    </>
  );
}

/**
 * Shows an endpoint key and its launch command, or an agent install command, once.
 * The caller drops the secret on close.
 */
export function SecretPanel({ secret }: { secret: EndpointSecret }) {
  if (secret.kind === 'agent') {
    return (
      <div className="grid gap-4">
        <div className="grid gap-1.5">
          <CommandBlock command={secret.command} label="Run this on your GPU box" />
          <p className="text-xs text-muted-foreground">
            Ubuntu 22.04 or later with the NVIDIA driver installed and a Hopper GPU (H100, H200). It
            installs Docker if needed, then starts Pearl’s node, Pearl’s vLLM miner and the Erica
            CFO Labs agent. The agent connects out to Erica CFO Labs, so the box needs no open port.
            Takes about 10 minutes plus the model download.
          </p>
        </div>
        <Warning>
          The command contains your agent token, and you won’t see it again. Anyone with it can
          receive jobs for this endpoint. If it leaks, rotate the token and run the new command.
        </Warning>
      </div>
    );
  }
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
        <CommandBlock command={secret.command} label="Start your miner with it" />
        <p className="text-xs text-muted-foreground">
          This is the command from Pearl’s vLLM miner README, with your key added. Erica CFO Labs
          sends the key with every request, so only Erica CFO Labs can use your GPU through this
          endpoint.
        </p>
      </div>
      <Warning>
        You won’t see this key again. If you lose it, rotate the key and restart your miner.
      </Warning>
    </div>
  );
}
