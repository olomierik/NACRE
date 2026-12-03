export interface Me {
  user: { id: string; email: string; role: 'developer' | 'miner' | 'admin'; createdAt: string };
  account: { id: string; name: string; status: 'active' | 'suspended' };
  /** aal is the session's level: aal2 means it passed a 2FA challenge. */
  mfa: { enrolled: boolean; satisfied: boolean; aal: 'aal1' | 'aal2' };
}

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ProviderDto {
  slug: string;
  name: string;
  resaleAllowed: boolean;
}

export interface ProviderKeyDto {
  id: string;
  provider: { slug: string; name: string };
  last4: string;
  status: 'valid' | 'invalid';
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ByokPolicy = 'byok_first' | 'byok_only' | 'platform_only';

export interface RoutingSettings {
  byokPolicy: ByokPolicy;
  allowPlatformFallback: boolean;
  allowModelFallback: boolean;
  plan: Plan;
}

export type Plan = 'free' | 'pro' | 'team';

/** Amounts are strings of integer micro-dollars. */
export interface BillingSummary {
  balanceMicros: string;
  heldMicros: string;
  creditLimitMicros: string;
  spend24hMicros: string;
  spend30dMicros: string;
  requests24h: number;
  requests30d: number;
  plan: Plan;
  subscriptionStatus: string | null;
  currentPeriodEnd: string | null;
  billing: {
    enabled: boolean;
    topupPresetsCents: number[];
    topupMinCents: number;
    topupMaxCents: number;
    plans: { pro: boolean; team: boolean };
  };
}

export type LedgerType =
  | 'topup'
  | 'usage'
  | 'platform_fee'
  | 'subscription'
  | 'refund'
  | 'miner_earning'
  | 'payout'
  | 'adjustment';

export interface LedgerEntryDto {
  id: string;
  type: LedgerType;
  amountMicros: string;
  description: string | null;
  createdAt: string;
}

export interface CatalogProvider {
  slug: string;
  name: string;
  /** Nacre can serve this route with its own key, billed from credits. */
  platform: boolean;
  yourKey: 'valid' | 'invalid' | null;
  usable: boolean;
}

export interface CatalogModel {
  id: string;
  displayName: string;
  vendor: string;
  contextLength: number;
  maxOutputTokens: number;
  inputPriceMicrosPer1M: string;
  outputPriceMicrosPer1M: string;
  capabilities: { tools: boolean; vision: boolean; jsonMode: boolean };
  byokOnly: boolean;
  availableToYou: boolean;
  providers: CatalogProvider[];
}

export interface Catalog {
  data: CatalogModel[];
  aliases: { id: string; models: string[] }[];
}

export type UsageRange = '24h' | '7d' | '30d';

export interface UsageMetrics {
  requests: number;
  spendMicros: string;
  inputTokens: number;
  outputTokens: number;
}

export interface KeyRef {
  id: string;
  name: string;
  prefix: string | null;
  revoked: boolean;
}

export interface ProviderRef {
  slug: string;
  name: string;
}

export interface UsageSummary {
  range: UsageRange;
  bucketSeconds: number;
  totals: UsageMetrics & {
    errors: number;
    latencyP50Ms: number | null;
    latencyP95Ms: number | null;
    ttftP50Ms: number | null;
  };
  series: (UsageMetrics & { t: string; errors: number })[];
  byModel: (UsageMetrics & { model: string })[];
  byKey: (UsageMetrics & { key: KeyRef })[];
  byProvider: (UsageMetrics & { provider: ProviderRef | null; credential: 'platform' | 'byok' })[];
}

export interface RequestLogEntry {
  id: string;
  requestId: string;
  createdAt: string;
  model: string;
  provider: ProviderRef | null;
  credential: 'platform' | 'byok';
  key: KeyRef;
  status: 'success' | 'error' | 'client_closed';
  errorCode: string | null;
  stream: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  usageEstimated: boolean;
  priceMicros: string;
  latencyMs: number | null;
  ttftMs: number | null;
}

export interface RequestLogFilters {
  status?: RequestLogEntry['status'];
  model?: string;
  key?: string;
}
