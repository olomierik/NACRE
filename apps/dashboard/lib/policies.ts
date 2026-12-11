import 'server-only';
import { parseUsd, safeParsePolicy, type PolicyRules } from '@aetherpay/core';
import { describePolicy } from '@aetherpay/policy-compiler';

export interface PolicyView {
  id: string;
  name: string;
  agentId: string | null;
  enabled: boolean;
  sourceText: string | null;
  compiledBy: string;
  updatedAt: Date;
  rules: PolicyRules | null;
  json: string;
  summary: string[];
}

/** Stored rules are re-validated on read; the API enforces an invalid policy as "deny all". */
export function viewPolicy(p: {
  id: string;
  name: string;
  agentId: string | null;
  enabled: boolean;
  sourceText: string | null;
  compiledBy: string | null;
  updatedAt: Date;
  rules: unknown;
}): PolicyView {
  const parsed = safeParsePolicy(p.rules);
  return {
    id: p.id,
    name: p.name,
    agentId: p.agentId,
    enabled: p.enabled,
    sourceText: p.sourceText,
    compiledBy: p.compiledBy ?? 'manual',
    updatedAt: p.updatedAt,
    rules: parsed.success ? parsed.data : null,
    json: JSON.stringify(p.rules, null, 2),
    summary: parsed.success
      ? describePolicy(parsed.data)
      : [
          'This stored policy is invalid and is enforced as "deny every payment". Edit or delete it.',
        ],
  };
}

/** Tightest enabled limit for a period across policies, in micros (undefined = no limit). */
export function tightestLimit(
  policies: PolicyView[],
  key: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'total' | 'perRequest',
): bigint | undefined {
  let min: bigint | undefined;
  for (const p of policies) {
    if (!p.enabled) continue;
    if (!p.rules) return 0n;
    const v = p.rules.limits[key];
    if (v === undefined) continue;
    const m = parseUsd(v);
    if (min === undefined || m < min) min = m;
  }
  return min;
}
