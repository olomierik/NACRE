import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Terms of service' };

const SECTIONS: { title: string; body: React.ReactNode }[] = [
  {
    title: `What ${BRAND} is`,
    body: `${BRAND} is software that checks what an AI agent may spend or trade against limits you set, and records what happened. It is non-custodial: we never hold your funds, private keys or recovery phrases. Payments and swaps are signed by wallets you control and settle on public blockchains.`,
  },
  {
    title: 'Your account',
    body: 'You sign in with a wallet. You are responsible for that wallet, its keys and everything signed with it, and for the agents and API keys you create. Keep agent keys secret; revoke any you think leaked.',
  },
  {
    title: 'Limits and their effect',
    body: 'Sealed limits are enforced by our server before an order or payment is approved, and, for on-chain vault contracts you deploy, by that contract. Limits reduce risk; they do not remove it. Prices come from Chainlink oracles and can be stale, paused or wrong; swaps can fill worse than quoted within the slippage you allow; networks can be congested or fail.',
  },
  {
    title: 'No advice',
    body: `Nothing on ${BRAND} is investment, financial, legal or tax advice. Backtests and track records describe the past and do not predict results. You decide what your agents do.`,
  },
  {
    title: 'Eligibility',
    body: (
      <>
        You must be able to form a binding contract and use the service lawfully where you live.
        Robinhood stock tokens are not offered to US persons; LIVE trading of them is not available
        to US persons. See the{' '}
        <Link href="/risk" className="text-[var(--l-cyan)] hover:underline">
          risk notice
        </Link>
        .
      </>
    ),
  },
  {
    title: 'Acceptable use',
    body: `Do not use ${BRAND} to break the law, to launder money, to evade sanctions, to attack or overload our systems or anyone else’s, or to list services in the marketplace that you do not operate or that mislead buyers. We may remove listings and suspend accounts that do.`,
  },
  {
    title: 'Paid plans',
    body: 'Pro is paid in USDC from your wallet. Each verified payment adds whole months to your project; payments are final once confirmed on chain, except where the law requires a refund. Plan limits are shown on the pricing page and may change with notice; time already paid keeps the limits it was bought with.',
  },
  {
    title: 'Smart contracts',
    body: 'The AetherVault contract has not been audited yet. Deploying and funding it is your choice and at your risk. Contract code is public in our repository.',
  },
  {
    title: 'Third parties',
    body: 'Wallets, blockchains, oracles, decentralized exchanges and marketplace services are run by others. We do not control them and are not responsible for their availability, fees or conduct.',
  },
  {
    title: 'Email and Google sign-in',
    body: 'If you connect with an email or Google account, Privy (privy.io) creates and protects that wallet and holds the email address. Privex Labs receives only the wallet address.',
  },
  {
    title: 'Software credits',
    body: (
      <>
        Phone wallets connect through WalletConnect. Portions © 2025 Reown, Inc. All Rights
        Reserved.{' '}
        <a href="/licenses/walletconnect.txt" className="text-[var(--l-cyan)] hover:underline">
          Licence
        </a>
        .
      </>
    ),
  },
  {
    title: 'Liability',
    body: 'The service is provided as is. To the extent the law allows, we are not liable for indirect or consequential losses, lost profits, or losses from market moves, oracle errors, smart-contract behaviour or the actions of your agents, and our total liability is limited to what you paid us in the 12 months before the claim.',
  },
  {
    title: 'Changes',
    body: `We may update these terms. We will post the new version here with its date; continuing to use ${BRAND} after that means you accept it.`,
  },
];

export default function Terms() {
  return (
    <PublicPage
      label="Legal"
      title="Terms of service"
      intro={<>Last updated 12 December 2026.</>}
      width="max-w-3xl"
    >
      <div className="space-y-6">
        {SECTIONS.map((s) => (
          <section key={s.title}>
            <h2 className="text-lg font-semibold">{s.title}</h2>
            <div className="mt-1 text-sm leading-relaxed text-[var(--l-dim)]">{s.body}</div>
          </section>
        ))}
      </div>
    </PublicPage>
  );
}
