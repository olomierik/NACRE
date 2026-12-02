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
