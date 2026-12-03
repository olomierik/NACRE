import type { Metadata } from 'next';
import { connection } from 'next/server';
import { WalletApp } from '@/components/wallet/wallet-app';

export const metadata: Metadata = { title: 'Wallet' };

export default async function WalletPage() {
  // Rendered per request so Next.js can put the CSP nonce on its scripts (src/proxy.ts).
  await connection();
  return <WalletApp />;
}
