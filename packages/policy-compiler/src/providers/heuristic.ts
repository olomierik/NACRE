/**
 * Offline, deterministic "provider": recognizes common English policy phrases with
 * regular expressions and fills in the same wire format an LLM would. No network, no
 * keys, no cost. Good enough for simple policies and as a fallback when no LLM is set.
 */
import { NETWORKS } from '@aetherpay/core';
import type { WirePolicy } from '../wire.js';
import type { JsonRequest, LLMProvider } from './types.js';

const NUM = String.raw`\$?\s*(\d+(?:\.\d+)?)\s*(?:usd|usdc|dollars?|bucks|cents?)?`;

const PERIOD_WORDS: Array<[RegExp, keyof WirePolicy['limits']]> = [
  [/\b(?:per|a|an|each|every)\s+hour\b|\bhourly\b/i, 'hourly'],
  [/\b(?:per|a|each|every)\s+day\b|\bdaily\b|\b(?:per|a)\s+24\s*h(?:ours?)?\b/i, 'daily'],
  [/\b(?:per|a|each|every)\s+week\b|\bweekly\b/i, 'weekly'],
  [/\b(?:per|a|each|every)\s+month\b|\bmonthly\b/i, 'monthly'],
  [
    /\b(?:per|a|each|every)\s+(?:request|call|payment|transaction|purchase)\b|\bper[- ]request\b/i,
    'perRequest',
  ],
  [/\b(?:in\s+total|total|overall|lifetime|altogether|in\s+all)\b/i, 'total'],
];

const DOMAIN = String.raw`(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}`;
const DOMAIN_RE = new RegExp(String.raw`(?:https?:\/\/)?(${DOMAIN})`, 'gi');

const DAY_NAMES: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

function emptyWire(): WirePolicy {
  const lists = () => ({ domains: null, networks: null, assets: null, payTo: null });
  return {
    limits: {
      perRequest: null,
      hourly: null,
      daily: null,
      weekly: null,
      monthly: null,
      total: null,
    },
    rateLimit: null,
    allow: lists(),
    deny: lists(),
    schedule: null,
    testnetOnly: null,
    requireBond: null,
    explanation: [],
    unsupported: [],
  };
}

function push(list: string[] | null, value: string): string[] {
  const next = list ?? [];
  if (!next.includes(value)) next.push(value);
  return next;
}

function fmt(n: string): string {
  // Keep at most 6 decimals, drop trailing zeros.
  const [i = '0', f = ''] = n.split('.');
  const frac = f.slice(0, 6).replace(/0+$/, '');
  return frac ? `${i}.${frac}` : i;
}

/** Network names people actually type → CAIP-2 ids (mainnet unless they say testnet). */
function networksIn(text: string): string[] {
  const t = text.toLowerCase();
  const out: string[] = [];
  const add = (id: string) => {
    if (!out.includes(id)) out.push(id);
  };
  const testnet = /\b(?:testnet|sepolia|amoy|devnet)\b/.test(t);
  if (/\bbase\b/.test(t)) add(testnet ? 'eip155:84532' : 'eip155:8453');
  if (/\barbitrum\b/.test(t)) add(testnet ? 'eip155:421614' : 'eip155:42161');
  if (/\bpolygon\b/.test(t)) add(testnet ? 'eip155:80002' : 'eip155:137');
  if (/\bsolana\b/.test(t)) {
    add(
      testnet
        ? 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
        : 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    );
  }
  if (/\b(?:evm|ethereum[- ]compatible)\b/.test(t)) add('eip155:*');
  for (const n of Object.values(NETWORKS)) if (t.includes(n.toLowerCase())) add(n);
  return out;
}

function domainsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DOMAIN_RE)) {
    const d = (m[1] ?? '').toLowerCase();
    // Skip things that look like amounts or file names rather than hosts.
    if (/^\d+(\.\d+)+$/.test(d) || /\.(?:json|ts|js|md)$/.test(d)) continue;
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/** A dollar amount that may use thousands separators ("$5,000"). */
const BOND_NUM = String.raw`\$\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)|(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:usdc?|dollars?)\b`;

/**
 * An amount right next to the word "bond" is a bond size, not a spending limit:
 * "$5,000 bond", "5000 USDC in bond", "bond of at least $5000", "bonded with over $5k".
 */
function isBondAmount(clause: string, index: number, length: number): boolean {
  const before = clause.slice(Math.max(0, index - 40), index);
  const after = clause.slice(index + length, index + length + 30);
  return (
    /^(?:,\d{3})*(?:\.\d+)?\s*(?:usdc?\s+|dollars?\s+)?(?:or more\s+)?(?:in\s+)?bond/i.test(
      after,
    ) ||
    /\bbond(?:ed)?\s+(?:(?:of|with|size|amount|above|over|minimum|min|at least|more than|>=|≥)\s*)+$/i.test(
      before,
    )
  );
}

const SENTENCE_SPLIT =
  /(?<=[.;!?\n])\s+|\s*,\s*(?:and\s+)?(?=(?:never|don'?t|do not|only|no more|max|at most|limit|cap|block|deny|allow|up to|spend)\b)/i;

export function heuristicCompile(text: string): WirePolicy {
  const w = emptyWire();
  const clauses = text
    .split(SENTENCE_SPLIT)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const lower = clause.toLowerCase();
    let understood = false;

    // --- Spending limits -------------------------------------------------------------
    // Each amount takes the period phrase that follows it ("$0.10 per request and $25 a
    // day"); an amount with no period after a "max"-style phrase is a per-request cap.
    const amountRe = new RegExp(NUM, 'gi');
    const amounts = [...clause.matchAll(amountRe)].filter(
      (m) => /\$|usd|dollar|buck|cent/i.test(m[0]) && !isBondAmount(clause, m.index, m[0].length),
    );
    for (const [idx, m] of amounts.entries()) {
      const value = m[1];
      if (!value) continue;
      const from = m.index + m[0].length;
      const to = amounts[idx + 1]?.index ?? clause.length;
      const after = clause.slice(from, to);
      const key =
        PERIOD_WORDS.find(([re]) => re.test(after))?.[1] ??
        (/\b(?:max|maximum|at most|up to|no more than|cap|limit|more than)\b/i.test(clause)
          ? 'perRequest'
          : undefined);
      if (!key) continue;
      const amount = /cents?/i.test(m[0]) ? fmt(String(Number(value) / 100)) : fmt(value);
      w.limits[key] = amount;
      w.explanation.push(`${labelFor(key)} limit of $${amount}.`);
      understood = true;
    }

    // --- Rate limit ------------------------------------------------------------------
    const rate =
      /(\d+)\s*(?:requests?|calls?|payments?)\s*(?:per|a|an|every|each|\/)\s*(second|sec|minute|min|hour|hr|day)\b/i.exec(
        clause,
      );
    if (rate?.[1] && rate[2]) {
      const unit = rate[2].toLowerCase();
      const seconds = unit.startsWith('s')
        ? 1
        : unit.startsWith('m')
          ? 60
          : unit.startsWith('h')
            ? 3600
            : 86400;
      w.rateLimit = { maxRequests: Number(rate[1]), windowSeconds: seconds };
      w.explanation.push(
        `At most ${rate[1]} paid requests per ${unit.replace(/^(sec|min|hr)$/, (u) => ({ sec: 'second', min: 'minute', hr: 'hour' })[u] ?? u)}.`,
      );
      understood = true;
    }

    // --- Bonded APIs only ------------------------------------------------------------
    if (
      /\bbond(?:ed|s)?\b/i.test(clause) &&
      /\b(?:only|just|require[sd]?|must|need|backed|with)\b/i.test(clause) &&
      !/\b(?:don'?t|do not|no need|not required|needn'?t)\b/i.test(clause)
    ) {
      const rb: NonNullable<WirePolicy['requireBond']> = { minBondUsd: null, minUptimePct: null };
      const bondAmount = [...clause.matchAll(new RegExp(BOND_NUM, 'gi'))].find((m) =>
        isBondAmount(clause, m.index, m[0].length),
      );
      const bondValue = bondAmount?.[1] ?? bondAmount?.[2];
      if (bondValue) rb.minBondUsd = fmt(bondValue.replace(/,/g, ''));
      const uptime =
        /(\d{2,3}(?:\.\d+)?)\s*%\s*(?:uptime|up\b|availability)|(?:uptime|availability)[^\d%]{0,20}(\d{2,3}(?:\.\d+)?)\s*%/i.exec(
          clause,
        );
      const pct = uptime?.[1] ?? uptime?.[2];
      if (pct) rb.minUptimePct = Number(pct);
      w.requireBond = rb;
      const parts: string[] = [];
      if (rb.minBondUsd) parts.push(`a bond of at least $${rb.minBondUsd}`);
      if (rb.minUptimePct !== null) parts.push(`at least ${String(rb.minUptimePct)}% uptime`);
      w.explanation.push(
        `Only pay bonded APIs${parts.length > 0 ? ` with ${parts.join(' and ')}` : ''}.`,
      );
      understood = true;
    }

    // --- Testnet only ----------------------------------------------------------------
    if (
      /\b(?:only|just)\b.*\btestnets?\b|\btestnets?\s+only\b|\bno\s+mainnet\b|\bnever\b.*\bmainnet\b/i.test(
        clause,
      )
    ) {
      w.testnetOnly = true;
      w.explanation.push('Only testnet payments.');
      understood = true;
    }

    // --- Domains and networks: allow vs deny -----------------------------------------
    const negative =
      /\b(?:never|don'?t|do not|no|block|deny|forbid|ban|exclude|except|avoid|not)\b/i.test(clause);
    const positive =
      /\b(?:only|just|exclusively|allow(?:ed)?|whitelist|restrict(?:ed)? to)\b/i.test(clause);
    const domains = domainsIn(clause);
    if (domains.length > 0 && (negative || positive)) {
      const side = negative ? 'deny' : 'allow';
      for (const d of domains) w[side].domains = push(w[side].domains, d);
      w.explanation.push(`${side === 'deny' ? 'Never pay' : 'Only pay'} ${domains.join(', ')}.`);
      understood = true;
    }
    const networks =
      w.testnetOnly &&
      /testnet/i.test(clause) &&
      !/\b(base|arbitrum|polygon|solana)\b/i.test(clause)
        ? []
        : networksIn(clause);
    if (networks.length > 0 && (negative || positive || /\bon\b/i.test(lower))) {
      const side = negative ? 'deny' : 'allow';
      for (const n of networks) w[side].networks = push(w[side].networks, n);
      w.explanation.push(
        `${side === 'deny' ? 'Never pay on' : 'Only pay on'} ${networks.join(', ')}.`,
      );
      understood = true;
    }
    if (/\b(?:only|just)\b[^.]*\busdc\b/i.test(clause)) {
      w.allow.assets = push(w.allow.assets, 'USDC');
      w.explanation.push('Only pay in USDC.');
      understood = true;
    }

    // --- Schedule --------------------------------------------------------------------
    const sched = scheduleIn(clause);
    if (sched) {
      w.schedule = {
        ...(w.schedule ?? { timezone: 'UTC', days: null, startHour: null, endHour: null }),
        ...sched,
      };
      w.explanation.push('Only during the given schedule.');
      understood = true;
    }

    if (!understood) w.unsupported.push(clause);
  }
  return w;
}

function scheduleIn(clause: string): Partial<NonNullable<WirePolicy['schedule']>> | null {
  const out: Partial<NonNullable<WirePolicy['schedule']>> = {};
  const lower = clause.toLowerCase();
  if (/\bweekdays?\b|\bbusiness days\b|\bmonday\s*(?:to|-|through|thru)\s*friday\b/.test(lower))
    out.days = [1, 2, 3, 4, 5];
  else if (/\bweekends?\b/.test(lower)) out.days = [0, 6];
  else {
    const days = [
      ...lower.matchAll(
        /\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|sday|nesday|urday|rsday)?s?\b/g,
      ),
    ]
      .map((m) => DAY_NAMES[m[1] ?? ''])
      .filter((d): d is number => d !== undefined);
    if (days.length > 0 && /\b(?:only|on)\b/.test(lower)) out.days = [...new Set(days)].sort();
  }
  const hours =
    /\bbetween\s+(\d{1,2})(?::00)?\s*(am|pm)?\s*(?:and|-|to)\s*(\d{1,2})(?::00)?\s*(am|pm)?/i.exec(
      clause,
    ) ??
    /\bfrom\s+(\d{1,2})(?::00)?\s*(am|pm)?\s*(?:to|-|until|till)\s*(\d{1,2})(?::00)?\s*(am|pm)?/i.exec(
      clause,
    );
  if (hours) {
    out.startHour = to24(Number(hours[1]), hours[2]);
    out.endHour = to24(Number(hours[3]), hours[4] ?? hours[2]);
    if (out.endHour === 0) out.endHour = 24;
  } else if (/\bbusiness hours\b|\bworking hours\b/.test(lower)) {
    out.startHour = 9;
    out.endHour = 17;
  }
  const tz = /\b(UTC|GMT|[A-Z][a-z]+\/[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z_]+)?)\b/.exec(clause);
  if (tz?.[1] && Object.keys(out).length > 0) out.timezone = tz[1] === 'GMT' ? 'UTC' : tz[1];
  return Object.keys(out).length > 0 ? out : null;
}

function to24(h: number, meridiem: string | undefined): number {
  const m = meridiem?.toLowerCase();
  if (m === 'pm' && h < 12) return h + 12;
  if (m === 'am' && h === 12) return 0;
  return h;
}

function labelFor(key: keyof WirePolicy['limits']): string {
  return {
    perRequest: 'Per-request',
    hourly: 'Hourly',
    daily: 'Daily (rolling 24h)',
    weekly: 'Weekly (rolling 7 days)',
    monthly: 'Monthly (rolling 30 days)',
    total: 'Lifetime',
  }[key];
}

export class HeuristicProvider implements LLMProvider {
  readonly name = 'heuristic';
  readonly model = 'rules-v1';

  /** Reads the user's text from the prompt (between the policy tags). */
  generateJson(req: JsonRequest): Promise<unknown> {
    const m = /<policy>\n?([\s\S]*?)\n?<\/policy>/.exec(req.prompt);
    return Promise.resolve(heuristicCompile(m?.[1] ?? req.prompt));
  }
}
