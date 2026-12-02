export interface Me {
  user: { id: string; email: string; role: 'developer' | 'miner' | 'admin'; createdAt: string };
  account: { id: string; name: string; status: 'active' | 'suspended' };
  mfa: { enrolled: boolean; satisfied: boolean };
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
  plan: 'free' | 'pro' | 'team';
}
