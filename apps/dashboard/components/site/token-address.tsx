'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PIX_TOKEN } from '@/lib/token';

const { address, explorerUrl, symbol } = PIX_TOKEN;

/** The $PIX contract address, with a button that copies it in full. */
export function TokenAddress() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state !== 'copied') return;
    const t = setTimeout(() => {
      setState('idle');
    }, 2000);
    return () => {
      clearTimeout(t);
    };
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setState('copied');
    } catch {
      setState('failed');
    }
  };

  return (
    <div className="w-fit max-w-full">
      <div className="flex max-w-full items-center gap-3 rounded-xl border border-[var(--l-line)] bg-[#05090b]/70 py-1 pr-1 pl-4 text-sm">
        <span className="shrink-0 text-[var(--l-dim)]">${symbol} on Base</span>
        <a
          href={explorerUrl}
          target="_blank"
          rel="noreferrer"
          title={address}
          aria-label={`$${symbol} contract ${address} on Basescan`}
          className="flex min-h-11 min-w-0 items-center font-mono text-[13px] hover:underline"
        >
          <span className="hidden md:inline">{address}</span>
          <span className="md:hidden">
            {address.slice(0, 6)}…{address.slice(-4)}
          </span>
        </a>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={`Copy the $${symbol} contract address`}
          className="flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[var(--l-cyan)] hover:bg-white/5"
        >
          {state === 'copied' ? (
            <Check className="size-4" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
          {state === 'copied' ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p role="status" className={state === 'failed' ? 'mt-2 text-[13px] break-all' : 'sr-only'}>
        {state === 'copied' ? 'Address copied' : null}
        {state === 'failed' ? `Your browser blocked copying. The address is ${address}` : null}
      </p>
    </div>
  );
}
