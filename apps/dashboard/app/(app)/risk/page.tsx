import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Risk notice' };

const RISKS: [string, string][] = [
  [
    'You can lose money',
    'LIVE trading makes real swaps with real funds. Prices can fall fast, including between a quote and a fill. A loss limit stops new buying after a loss; it cannot undo the loss.',
  ],
  [
    'Agents make mistakes',
    'AI agents can misread instructions, be manipulated by what they read (prompt injection) or loop. Sealed limits cap the damage; keep them tight and start on paper.',
  ],
  [
    'Oracle and market data',
    'Prices come from Chainlink feeds. Stock-token feeds pause outside US market hours; stale prices are refused, which can block an order you wanted. Feeds can be wrong.',
  ],
  [
    'Liquidity and slippage',
    'Swaps use Uniswap pools. Thin pools mean worse prices; orders are refused or fill below the quote within the slippage limit.',
  ],
  [
    'Smart contracts',
    'Uniswap, token contracts and the AetherVault contract can have bugs. AetherVault is not audited yet.',
  ],
  [
    'Stock tokens',
    'Robinhood Chain stock tokens track share prices but are tokens, not shares: no voting rights, and terms set by their issuer. They are not offered to US persons, and may be restricted where you live.',
  ],
  [
    'Wallet security',
    `Whoever holds a wallet’s keys controls its funds. ${BRAND} cannot recover lost keys, reverse transactions or freeze stolen funds.`,
  ],
  [
    'Pay-per-call services',
    `Marketplace services are run by their sellers. ${BRAND} checks their price lists, not their quality. Your spending policies decide what an agent may pay.`,
  ],
];

export default function Risk() {
  return (
    <PublicPage
      label="Legal"
      title="Risk notice"
      intro={<>Read this before you turn on LIVE trading or fund a vault contract.</>}
      width="max-w-3xl"
    >
      <div className="space-y-4">
        {RISKS.map(([t, b]) => (
          <section key={t} className="panel p-5">
            <h2 className="font-semibold">{t}</h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--l-dim)]">{b}</p>
          </section>
        ))}
      </div>
      <p className="mt-6 text-xs text-[var(--l-dim)]">
        Not investment advice. Backtests and leaderboards describe the past only.
      </p>
    </PublicPage>
  );
}
