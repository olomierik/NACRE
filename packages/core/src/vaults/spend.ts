/**
 * Spend vaults: an agent's payment rules, sealed. The rules are an ordinary AetherPay
 * policy (limits, allow/deny lists, schedule, rate limit) plus an approval threshold:
 * a payment above it waits for a person to approve it in the dashboard.
 */
import { z } from 'zod';
import { addressEquals } from '../chains.js';
import { parseUsd } from '../money.js';
import { matchDomain } from '../policy/engine.js';
import { policyRulesSchema, usdAmountSchema, type PolicyRules } from '../policy/schema.js';
import { LooseningCollector, type Loosening } from './seal.js';

export const spendVaultRulesSchema = z
  .object({
    policy: policyRulesSchema.default(policyRulesSchema.parse({})),
    /** Payments above this USD amount need a person's approval. Unset = never. */
    approvalAbove: usdAmountSchema.optional(),
  })
  .strict();

export type SpendVaultRules = z.output<typeof spendVaultRulesSchema>;
export type SpendVaultRulesInput = z.input<typeof spendVaultRulesSchema>;

export function parseSpendVaultRules(input: unknown): SpendVaultRules {
  return spendVaultRulesSchema.parse(input ?? {});
}

const usd = (v: string | undefined) => (v === undefined ? undefined : parseUsd(v));

/** True if every pattern in `to` is covered by some pattern in `from`. */
function domainCovered(from: string, to: string): boolean {
  if (from === to) return true;
  // "*.example.com" covers "api.example.com" and "*.api.example.com".
  return from.startsWith('*.') && matchDomain(from, to.replace(/^\*\./, 'x.'));
}

/** Every rule the change from `from` to `to` would loosen (empty = tightening only). */
export function spendLoosenings(from: SpendVaultRules, to: SpendVaultRules): Loosening[] {
  const c = new LooseningCollector();
  const a: PolicyRules = from.policy;
  const b: PolicyRules = to.policy;

  for (const k of ['perRequest', 'hourly', 'daily', 'weekly', 'monthly', 'total'] as const) {
    c.max(`limits.${k}`, usd(a.limits[k]), usd(b.limits[k]));
  }
  if (a.rateLimit) {
    if (!b.rateLimit)
      c.add('rateLimit', `${a.rateLimit.maxRequests}/${a.rateLimit.windowSeconds}s`, 'none');
    else {
      c.max('rateLimit.maxRequests', a.rateLimit.maxRequests, b.rateLimit.maxRequests);
      c.min('rateLimit.windowSeconds', a.rateLimit.windowSeconds, b.rateLimit.windowSeconds);
    }
  }

  const eqAddr = (x: string, y: string) => addressEquals('eip155:1', x, y) || x === y;
  c.allowList('allow.domains', a.allow.domains, b.allow.domains, domainCovered);
  c.allowList('allow.networks', a.allow.networks, b.allow.networks);
  c.allowList('allow.assets', a.allow.assets, b.allow.assets, eqAddr);
  c.allowList('allow.payTo', a.allow.payTo, b.allow.payTo, eqAddr);
  c.denyList('deny.domains', a.deny.domains, b.deny.domains);
  c.denyList('deny.networks', a.deny.networks, b.deny.networks);
  c.denyList('deny.assets', a.deny.assets, b.deny.assets, eqAddr);
  c.denyList('deny.payTo', a.deny.payTo, b.deny.payTo, eqAddr);

  if (a.schedule) {
    const s = b.schedule;
    if (!s) c.add('schedule', 'set', 'none');
    else {
      if (s.timezone !== a.schedule.timezone)
        c.add('schedule.timezone', a.schedule.timezone, s.timezone);
      c.allowList('schedule.days', a.schedule.days?.map(String), s.days?.map(String));
      const ha = a.schedule.hours;
      if (ha) {
        const hb = s.hours;
        if (!hb || hb.start < ha.start || hb.end > ha.end) {
          c.add(
            'schedule.hours',
            `${ha.start}-${ha.end}`,
            hb ? `${hb.start}-${hb.end}` : 'all day',
          );
        }
      }
    }
  }
  c.stayOn('testnetOnly', a.testnetOnly, b.testnetOnly);
  c.max('approvalAbove', usd(from.approvalAbove), usd(to.approvalAbove));
  return c.items;
}

/** Whether a payment of `amountMicros` needs approval under `rules`. */
export function needsApproval(rules: SpendVaultRules, amountMicros: bigint | undefined): boolean {
  if (rules.approvalAbove === undefined) return false;
  // A payment we cannot value in USD is treated as above any threshold.
  if (amountMicros === undefined) return true;
  return amountMicros > parseUsd(rules.approvalAbove);
}
