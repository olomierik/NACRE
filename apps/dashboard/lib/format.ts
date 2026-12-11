import { explorerTxUrl, getChain, microsToDecimal } from '@aetherpay/core';

export function usd(micros: bigint | null | undefined, opts: { exact?: boolean } = {}): string {
  if (micros === null || micros === undefined) return '—';
  const n = Number(micros) / 1_000_000;
  const abs = Math.abs(n);
  const digits = opts.exact || (abs > 0 && abs < 0.01) ? 6 : 2;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })}`;
}

export function usdDecimal(micros: bigint): string {
  return microsToDecimal(micros);
}

export function networkName(id: string): string {
  return getChain(id)?.name ?? id;
}

export function txUrl(network: string, tx: string | null): string | undefined {
  return tx ? explorerTxUrl(network, tx) : undefined;
}

export function shortAddr(a: string | null | undefined): string {
  if (!a) return '—';
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function timeAgo(d: Date, now = new Date()): string {
  const s = Math.round((now.getTime() - d.getTime()) / 1000);
  if (s < 60) return `${String(Math.max(s, 0))}s ago`;
  if (s < 3600) return `${String(Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${String(Math.floor(s / 3600))}h ago`;
  return d.toISOString().slice(0, 10);
}
