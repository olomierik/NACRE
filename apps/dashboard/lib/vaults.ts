import 'server-only';
import { spendVaultRulesSchema, type SpendVaultRules } from '@aetherpay/core';
import type { z } from 'zod';

function val(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** "" → undefined; "$1,000.50" → "1000.50". */
function money(form: FormData, key: string): string | undefined {
  const v = val(form, key).replace(/[$,\s]/g, '');
  return v === '' ? undefined : v;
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
  const minBondUsd = money(form, 'minBondUsd');
  const uptime = val(form, 'minUptimePct').replace(/%$/, '');
  const minUptimePct = uptime === '' ? undefined : Number(uptime);
  // Bond fields without the checkbox still mean "bonded only": better than silently dropping them.
  const requireBond =
    form.get('requireBond') || minBondUsd !== undefined || minUptimePct !== undefined
      ? {
          ...(minBondUsd === undefined ? {} : { minBondUsd }),
          ...(minUptimePct === undefined ? {} : { minUptimePct }),
        }
      : undefined;
  const r = spendVaultRulesSchema.safeParse({
    policy: {
      limits,
      allow: { ...(domains ? { domains } : {}), ...(payTo ? { payTo } : {}) },
      ...(form.get('testnetOnly') ? { testnetOnly: true } : {}),
      ...(requireBond ? { requireBond } : {}),
    },
    ...(approvalAbove === undefined ? {} : { approvalAbove }),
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
  const rb = r.policy.requireBond;
  if (rb) {
    const extra = [
      rb.minBondUsd === undefined ? '' : `a bond of at least $${rb.minBondUsd}`,
      rb.minUptimePct === undefined
        ? ''
        : `at least ${String(rb.minUptimePct)}% uptime over 30 days`,
    ].filter(Boolean);
    out.push(`Only bonded APIs${extra.length > 0 ? ` with ${extra.join(' and ')}` : ''}`);
  }
  if (r.approvalAbove !== undefined)
    out.push(`A person approves anything above $${r.approvalAbove}`);
  if (out.length === 0) out.push('No limits yet');
  return out;
}
