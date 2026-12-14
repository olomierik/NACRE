/**
 * Grading and scores. Pure: the platform runs a skill, then grades the output here on its
 * own servers, so a seller or buyer cannot report a pass the skill did not earn.
 */
import type { SkillCheck } from './schema.js';

export interface CheckResult {
  check: SkillCheck;
  passed: boolean;
}

export interface GradeResult {
  passed: boolean;
  results: CheckResult[];
}

function norm(s: string, caseSensitive: boolean | undefined): string {
  return caseSensitive ? s : s.toLowerCase();
}

function jsonField(root: unknown, path: string): { found: boolean; value: unknown } {
  let cur: unknown = root;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return { found: false, value: undefined };
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(key)) return { found: false, value: undefined };
      cur = cur[Number(key)];
    } else {
      if (!Object.hasOwn(cur, key)) return { found: false, value: undefined };
      cur = (cur as Record<string, unknown>)[key];
    }
  }
  return { found: cur !== undefined, value: cur };
}

/** Parses JSON output, also when an AI model wrapped it in a ```json fence. */
export function parseJsonOutput(output: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = output.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed);
  try {
    return { ok: true, value: JSON.parse(fenced?.[1] ?? trimmed) as unknown };
  } catch {
    return { ok: false };
  }
}

export function runCheck(check: SkillCheck, output: string, ms: number): boolean {
  switch (check.type) {
    case 'contains':
      return norm(output, check.caseSensitive).includes(norm(check.value, check.caseSensitive));
    case 'not_contains':
      return !norm(output, check.caseSensitive).includes(norm(check.value, check.caseSensitive));
    case 'contains_all': {
      const o = norm(output, check.caseSensitive);
      return check.values.every((v) => o.includes(norm(v, check.caseSensitive)));
    }
    case 'contains_any': {
      const o = norm(output, check.caseSensitive);
      return check.values.some((v) => o.includes(norm(v, check.caseSensitive)));
    }
    case 'equals':
      return (
        norm(output.trim(), check.caseSensitive) === norm(check.value.trim(), check.caseSensitive)
      );
    case 'json_valid':
      return parseJsonOutput(output).ok;
    case 'json_field_equals': {
      const parsed = parseJsonOutput(output);
      if (!parsed.ok) return false;
      const f = jsonField(parsed.value, check.path);
      if (!f.found) return false;
      // "42" and 42 count as equal: models and APIs differ on number formatting.
      if (typeof check.value === 'number' && typeof f.value === 'string')
        return f.value.trim() !== '' && Number(f.value) === check.value;
      if (typeof check.value === 'string' && typeof f.value === 'number')
        return check.value.trim() !== '' && Number(check.value) === f.value;
      return f.value === check.value;
    }
    case 'min_length':
      return output.length >= check.chars;
    case 'max_length':
      return output.length <= check.chars;
    case 'max_ms':
      return ms <= check.ms;
  }
}

export function gradeOutput(
  checks: readonly SkillCheck[],
  output: string,
  ms: number,
): GradeResult {
  const results = checks.map((check) => ({ check, passed: runCheck(check, output, ms) }));
  return { passed: results.every((r) => r.passed), results };
}

// ---------------------------------------------------------------------------------------------
// Scores and badges
// ---------------------------------------------------------------------------------------------

/** A verification run counts toward the "Verified" badge for this long. */
export const VERIFICATION_MAX_AGE_MS = 7 * 86_400_000;
/** Minimum tests, pass rate and real-use success for the badge. */
export const VERIFIED_MIN_TESTS = 3;
export const VERIFIED_MIN_PASS_BPS = 8000;
export const VERIFIED_MIN_SUCCESS_BPS = 9000;
/** Real-use success counts only once there are this many runs. */
export const MIN_RUNS_FOR_SUCCESS_RATE = 10;

export interface VerificationSummary {
  total: number;
  passed: number;
  hiddenTotal: number;
  hiddenPassed: number;
  finishedAt: Date;
}

export interface UsageSummary {
  runs: number;
  succeeded: number;
}

export type SkillBadge = 'verified' | 'tested' | 'untested' | 'failing';

export function passBps(passed: number, total: number): number | null {
  return total === 0 ? null : Math.round((passed / total) * 10_000);
}

/**
 * - verified: the latest platform check is recent, has enough tests, passes at least 80%,
 *   and real use (once there is enough of it) succeeds at least 90% of the time
 * - failing: the latest check passed under half its tests
 * - tested: checked, but not (yet) verified
 * - untested: never checked
 */
export function skillBadge(
  check: VerificationSummary | null,
  usage: UsageSummary,
  now: Date = new Date(),
): SkillBadge {
  if (!check || check.total === 0) return 'untested';
  const bps = passBps(check.passed, check.total) ?? 0;
  if (bps < 5000) return 'failing';
  const fresh = now.getTime() - check.finishedAt.getTime() <= VERIFICATION_MAX_AGE_MS;
  const usageOk =
    usage.runs < MIN_RUNS_FOR_SUCCESS_RATE ||
    (passBps(usage.succeeded, usage.runs) ?? 0) >= VERIFIED_MIN_SUCCESS_BPS;
  if (fresh && check.total >= VERIFIED_MIN_TESTS && bps >= VERIFIED_MIN_PASS_BPS && usageOk)
    return 'verified';
  return 'tested';
}

export const SKILL_BADGE_LABELS: Readonly<Record<SkillBadge, string>> = {
  verified: 'Verified',
  tested: 'Tested',
  untested: 'Not yet tested',
  failing: 'Failing checks',
};
