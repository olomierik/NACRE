/**
 * Deterministic plain-English summary of a policy, built from the validated rules (not
 * from the model's own explanation). The dashboard shows it next to the compiled JSON so
 * the user confirms what will actually be enforced.
 */
import { getChain, type PolicyRules } from '@aetherpay/core';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function networkName(id: string): string {
  if (id === '*') return 'any network';
  if (id === 'eip155:*') return 'any EVM chain';
  if (id === 'solana:*') return 'any Solana cluster';
  return getChain(id)?.name ?? id;
}

function list(xs: string[], map: (x: string) => string = (x) => x): string {
  const items = xs.map(map);
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

function hour(h: number): string {
  return `${String(h).padStart(2, '0')}:00`;
}

/** "0.5" -> "$0.50", "5" -> "$5", "0.001" -> "$0.001". */
function money(v: string): string {
  const [int, frac] = v.split('.');
  if (frac === undefined) return `$${v}`;
  return `$${int ?? '0'}.${frac.padEnd(2, '0')}`;
}

export function describePolicy(p: PolicyRules): string[] {
  const out: string[] = [];
  const l = p.limits;
  if (l.perRequest) out.push(`At most ${money(l.perRequest)} per payment.`);
  if (l.hourly) out.push(`At most ${money(l.hourly)} in any 1-hour window.`);
  if (l.daily) out.push(`At most ${money(l.daily)} in any 24-hour window.`);
  if (l.weekly) out.push(`At most ${money(l.weekly)} in any 7-day window.`);
  if (l.monthly) out.push(`At most ${money(l.monthly)} in any 30-day window.`);
  if (l.total) out.push(`At most ${money(l.total)} in total.`);
  if (p.rateLimit) {
    out.push(
      `At most ${String(p.rateLimit.maxRequests)} paid requests per ${seconds(p.rateLimit.windowSeconds)}.`,
    );
  }
  for (const side of ['allow', 'deny'] as const) {
    const s = p[side];
    const verb = side === 'allow' ? 'Only' : 'Never';
    if (s.domains) {
      out.push(
        s.domains.length === 0 && side === 'allow'
          ? 'No domain is allowed.'
          : `${verb} pay ${list(s.domains)}.`,
      );
    }
    if (s.networks) out.push(`${verb} pay on ${list(s.networks, networkName)}.`);
    if (s.assets) out.push(`${verb} pay in ${list(s.assets)}.`);
    if (s.payTo) out.push(`${verb} pay to ${list(s.payTo)}.`);
  }
  if (p.testnetOnly) out.push('Only testnet payments (no real money).');
  if (p.requireBond) {
    const extra: string[] = [];
    if (p.requireBond.minBondUsd !== undefined) {
      extra.push(`a bond of at least $${p.requireBond.minBondUsd}`);
    }
    if (p.requireBond.minUptimePct !== undefined) {
      extra.push(`at least ${String(p.requireBond.minUptimePct)}% uptime over 30 days`);
    }
    out.push(
      `Only pay bonded APIs${extra.length > 0 ? ` with ${extra.join(' and ')}` : ''} (refunded from the bond if they break their promise).`,
    );
  }
  if (p.schedule) {
    const parts: string[] = [];
    if (p.schedule.days) parts.push(`on ${list(p.schedule.days.map((d) => DAY[d] ?? String(d)))}`);
    if (p.schedule.hours) {
      parts.push(`between ${hour(p.schedule.hours.start)} and ${hour(p.schedule.hours.end)}`);
    }
    out.push(`Only ${parts.join(' ')} (${p.schedule.timezone}).`);
  }
  if (out.length === 0) out.push('No restrictions.');
  return out;
}

function seconds(s: number): string {
  if (s === 1) return 'second';
  if (s === 60) return 'minute';
  if (s === 3600) return 'hour';
  if (s === 86400) return 'day';
  if (s % 86400 === 0) return `${String(s / 86400)} days`;
  if (s % 3600 === 0) return `${String(s / 3600)} hours`;
  if (s % 60 === 0) return `${String(s / 60)} minutes`;
  return `${String(s)} seconds`;
}
