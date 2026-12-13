import 'server-only';
import type { EpochView, GuaranteeScore, GuaranteeView, PayoutView } from '@aetherpay/db';
import { publicGet } from '@/lib/public-api';

export interface Contracts {
  chainId: number;
  usdc: string;
  registry: string;
  bondVault: string;
  monitorStaking: string;
  settlement: string;
  disputeCourt: string;
}

export const RANGES = ['7d', '30d', '90d'] as const;
export type Range = (typeof RANGES)[number];

export interface ReliabilityReport {
  guarantee: GuaranteeView;
  range: Range;
  summary: GuaranteeScore | null;
  epochs: EpochView[];
}

export interface BuyerPayouts {
  buyer: string;
  claimableUsd: string;
  pendingUsd: string;
  claimedUsd: string;
  payouts: PayoutView[];
}

export function listBonded(url?: string) {
  const q = url ? `?url=${encodeURIComponent(url)}` : '';
  return publicGet<{ guarantees: GuaranteeView[]; contracts: Contracts | null }>(
    `/v1/guarantees${q}`,
    60,
  );
}

export function reliabilityReport(id: string, range: Range) {
  return publicGet<ReliabilityReport>(
    `/v1/guarantees/${encodeURIComponent(id)}/reliability?range=${range}`,
    60,
  );
}

export function buyerPayouts(address: string) {
  return publicGet<BuyerPayouts>(`/v1/payouts/${encodeURIComponent(address)}`, 0);
}

/** "$1,234.5" from a decimal dollar string. */
export function usdText(v: string, digits = 2): string {
  return `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: digits })}`;
}

export const BASESCAN: Record<number, string> = {
  8453: 'https://basescan.org',
  84532: 'https://sepolia.basescan.org',
};
