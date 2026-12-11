import 'server-only';
import {
  ARBITRUM_CHAIN_ID,
  ROBINHOOD_CHAIN_ID,
  spendVaultRulesSchema,
  tradeVaultRulesSchema,
  type SpendVaultRules,
  type TradeVaultRules,
} from '@aetherpay/core';
import { LIVE_CHAIN_ID, PriceSource, viemLiveChain, type LiveChain } from '@aetherpay/db';
import type { z } from 'zod';

const g = globalThis as unknown as {
  __aetherpayPrices?: PriceSource;
  __aetherpayLive?: LiveChain;
};

/** One cached Chainlink reader per server process. */
export function prices(): PriceSource {
  return (g.__aetherpayPrices ??= new PriceSource({
    rpcUrls: {
      ...(process.env.ROBINHOOD_RPC_URL
        ? { [ROBINHOOD_CHAIN_ID]: process.env.ROBINHOOD_RPC_URL }
        : {}),
      ...(process.env.ARBITRUM_RPC_URL
        ? { [ARBITRUM_CHAIN_ID]: process.env.ARBITRUM_RPC_URL }
        : {}),
    },
  }));
}

/** Arbitrum access for LIVE trade vaults (Uniswap quotes, balances, receipts). */
export function liveChain(): LiveChain {
  return (g.__aetherpayLive ??= viemLiveChain(prices().rpcUrls(LIVE_CHAIN_ID)));
}

function val(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** "" → undefined; "$1,000.50" → "1000.50". */
function money(form: FormData, key: string): string | undefined {
  const v = val(form, key).replace(/[$,\s]/g, '');
  return v === '' ? undefined : v;
}

function int(form: FormData, key: string, scale = 1): number | undefined {
  const v = val(form, key);
  if (v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * scale) : NaN;
}

function list(form: FormData, key: string): string[] | undefined {
  const items = val(form, key)
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length === 0 ? undefined : items;
}

function issues(err: z.ZodError): string {
  return err.issues
    .slice(0, 4)
    .map((i) => `${i.path.join('.') || 'rules'}: ${i.message}`)
    .join('; ');
}

export type Parsed<T> = { ok: true; rules: T } | { ok: false; error: string };

export function spendRulesFromForm(form: FormData): Parsed<SpendVaultRules> {
  const limits: Record<string, string> = {};
  for (const k of ['perRequest', 'hourly', 'daily', 'weekly', 'monthly', 'total']) {
    const m = money(form, k);
    if (m !== undefined) limits[k] = m;
  }
  const domains = list(form, 'domains');
  const payTo = list(form, 'payTo');
  const approvalAbove = money(form, 'approvalAbove');
  const r = spendVaultRulesSchema.safeParse({
    policy: {
      limits,
      allow: { ...(domains ? { domains } : {}), ...(payTo ? { payTo } : {}) },
      ...(form.get('testnetOnly') ? { testnetOnly: true } : {}),
    },
    ...(approvalAbove === undefined ? {} : { approvalAbove }),
  });
  return r.success ? { ok: true, rules: r.data } : { ok: false, error: issues(r.error) };
}

export function tradeRulesFromForm(form: FormData): Parsed<TradeVaultRules> {
  const symbols = form.getAll('symbols').filter((s): s is string => typeof s === 'string');
  const r = tradeVaultRulesSchema.safeParse({
    maxSessionLoss: money(form, 'maxSessionLoss'),
    maxOrder: money(form, 'maxOrder'),
    maxExposure: money(form, 'maxExposure'),
    maxLosingStreak: int(form, 'maxLosingStreak') ?? 0,
    maxOrders: int(form, 'maxOrders') ?? 0,
    cooldownAfterLossSec: int(form, 'cooldownMinutes', 60) ?? 0,
    maxPriceAgeSec: int(form, 'maxPriceAgeMinutes', 60) ?? 7_200,
    ...(symbols.length > 0 ? { symbols } : {}),
    agentMaySell: form.get('agentMaySell') !== null,
  });
  return r.success ? { ok: true, rules: r.data } : { ok: false, error: issues(r.error) };
}

/** Plain-English lines describing a vault's rules. */
export function describeSpendRules(r: SpendVaultRules): string[] {
  const out: string[] = [];
  const l = r.policy.limits;
  const names: Record<string, string> = {
    perRequest: 'per payment',
    hourly: 'per hour',
    daily: 'per day',
    weekly: 'per week',
    monthly: 'per month',
    total: 'in total while sealed',
  };
  for (const [k, label] of Object.entries(names)) {
    const v = l[k as keyof typeof l];
    if (v !== undefined) out.push(`At most $${v} ${label}`);
  }
  if (r.policy.allow.domains) out.push(`Only these sites: ${r.policy.allow.domains.join(', ')}`);
  if (r.policy.allow.payTo) out.push(`Only these recipients: ${r.policy.allow.payTo.join(', ')}`);
  if (r.policy.testnetOnly) out.push('Test networks only');
  if (r.approvalAbove !== undefined)
    out.push(`A person approves anything above $${r.approvalAbove}`);
  if (out.length === 0) out.push('No limits yet');
  return out;
}

export function describeTradeRules(r: TradeVaultRules): string[] {
  const out = [
    `Stop buying after a $${r.maxSessionLoss} session loss (realized and open)`,
    `At most $${r.maxOrder} per buy`,
    `At most $${r.maxExposure} held at once (at cost)`,
  ];
  if (r.maxLosingStreak > 0)
    out.push(`Stop after ${String(r.maxLosingStreak)} losing sells in a row`);
  if (r.maxOrders > 0) out.push(`At most ${String(r.maxOrders)} buys this session`);
  if (r.cooldownAfterLossSec > 0) {
    out.push(`Wait ${String(Math.round(r.cooldownAfterLossSec / 60))} min after a losing sell`);
  }
  out.push(`Refuse prices older than ${String(Math.round(r.maxPriceAgeSec / 60))} min`);
  out.push(r.symbols ? `Only: ${r.symbols.join(', ')}` : 'Any listed market');
  out.push(r.agentMaySell ? 'The agent may sell' : 'Only the owner sells');
  return out;
}
