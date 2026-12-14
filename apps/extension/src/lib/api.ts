/** The marketplace API, as the extension uses it. */

export type Badge = 'verified' | 'tested' | 'untested' | 'failing';

export interface SkillSummary {
  slug: string;
  name: string;
  summary: string;
  category: string;
  kind: 'INSTRUCTIONS' | 'ENDPOINT';
  priceUsd: string;
  freeTrialRuns: number;
  inputHint: string;
  seller: string;
  version: number;
  badge: Badge;
  check: {
    passed: number;
    total: number;
    hiddenPassed: number;
    hiddenTotal: number;
    at: string;
  } | null;
  usage30d: { uses: number; runs: number; successPct: number | null; avgMs: number | null };
  access: string[];
  url: string;
}

export interface RunResult {
  runId: string;
  ok: boolean;
  output: string | null;
  error: string | null;
  ms: number;
  chargedUsd: string;
  trial: boolean;
  trialsLeft: number;
  balanceUsd: string;
}

export interface Account {
  project: string;
  connection: string;
  creditUsd: string;
  spentTodayUsd: string;
  dailyLimitUsd: string;
  maxPerRunUsd: string;
  manageUrl: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const BADGE_LABELS: Record<Badge, string> = {
  verified: 'Verified',
  tested: 'Tested',
  untested: 'Not yet tested',
  failing: 'Failing checks',
};

export class SkillsApi {
  constructor(
    readonly baseUrl: string,
    private readonly token: string | null,
    private readonly f: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.f(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        'x-privex-client': 'extension',
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const err = (json.error ?? {}) as { code?: string; message?: string };
      throw new ApiError(
        res.status,
        err.code ?? 'HTTP_ERROR',
        err.message ?? `Request failed (HTTP ${String(res.status)})`,
      );
    }
    return json as T;
  }

  async search(q: string): Promise<SkillSummary[]> {
    const qs = new URLSearchParams({ limit: '30', ...(q.trim() ? { q: q.trim() } : {}) });
    return (await this.req<{ skills: SkillSummary[] }>('GET', `/v1/skills?${qs.toString()}`))
      .skills;
  }

  async mine(): Promise<SkillSummary[]> {
    return (await this.req<{ skills: SkillSummary[] }>('GET', '/v1/agent/skills/mine')).skills;
  }

  run(slug: string, input: string): Promise<RunResult> {
    return this.req('POST', `/v1/agent/skills/${encodeURIComponent(slug)}/run`, {
      input,
      channel: 'extension',
    });
  }

  pin(slug: string, pinned: boolean): Promise<{ ok: true }> {
    return this.req('POST', `/v1/agent/skills/${encodeURIComponent(slug)}/pin`, { pinned });
  }

  account(): Promise<Account> {
    return this.req('GET', '/v1/agent/skills/account');
  }
}

/** Short status line for a skill's scorecard. */
export function scoreLine(s: SkillSummary): string {
  const parts = [s.priceUsd === '0' ? 'Free' : `$${s.priceUsd}/use`];
  if (s.check) parts.push(`tests ${String(s.check.passed)}/${String(s.check.total)}`);
  if (s.usage30d.successPct !== null) parts.push(`${String(s.usage30d.successPct)}% ok`);
  parts.push(`${String(s.usage30d.uses)} uses`);
  return parts.join(' · ');
}
