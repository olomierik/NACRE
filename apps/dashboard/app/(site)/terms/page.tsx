import { BRAND } from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Terms of service' };

const SECTIONS: { title: string; body: React.ReactNode }[] = [
  {
    title: `What ${BRAND} is`,
    body: `${BRAND} runs a marketplace for AI skills, software that limits what an AI agent may spend, and a pilot of API guarantees backed by a seller’s own bond. We never hold your private keys or recovery phrases. We do hold one kind of balance for you: prepaid skills credit and the earnings of skill sellers, described below. Every other payment is signed by a wallet you control and settles on a public blockchain.`,
  },
  {
    title: 'Your account',
    body: 'You sign in with a wallet. You are responsible for that wallet, its keys and everything signed with it, and for the agents and API keys you create. Keep agent keys secret; revoke any you think leaked.',
  },
  {
    title: 'Skills: buying',
    body: 'You add skills credit by sending USDC to our address; we hold it and record it as a US dollar balance on your project. Credit pays for skills only, earns no interest and is not a bank deposit. Each paid use takes the price shown on the skill. A run that fails with an error is not charged. A skill can finish and still be wrong: test results describe past runs and promise nothing about yours, so check results that matter. Top-ups are final once confirmed on chain, except where the law requires a refund.',
  },
  {
    title: 'Skills: selling',
    body: 'You keep the rights to your skill and let us run, test, show and sell it. You must have the right to sell it, describe it honestly, and keep it free of harmful or hidden instructions. You earn 85% of each paid use and we keep 15%. You can ask to withdraw earnings from $10, in USDC on Base; we check each request and send it by hand. You are responsible for your own taxes. We may take a skill down that fails its tests, misleads buyers or breaks these terms.',
  },
  {
    title: 'What AI providers see',
    body: (
      <>
        When a skill runs on our website or in our browser extension, your input goes to Anthropic,
        whose Claude model does the work, or to the seller&rsquo;s own server if the skill runs
        there. Each skill page says which. See the{' '}
        <Link href="/privacy" className="text-[var(--l-cyan)] hover:underline">
          privacy policy
        </Link>
        .
      </>
    ),
  },
  {
    title: 'Limits and their effect',
    body: 'Sealed limits are enforced by our server before a payment is approved. Limits reduce risk; they do not remove it. Networks can be congested or fail, and a payment that settled on chain cannot be reversed by us.',
  },
  {
    title: 'Bonded guarantees',
    body: (
      <>
        This is a pilot on a test network. A guarantee is a promise made by the API provider, backed
        by the provider&rsquo;s own bond and paid as service credits under the published rules:
        results come from independent monitors and signed receipts, wait 24 hours for disputes, and
        can be claimed for 90 days.
        {BRAND} does not sell insurance, does not guarantee any API itself, and does not decide
        disputes, which go to an arbitrator multisig. Payouts are limited to the bond and to each
        epoch&rsquo;s cap. Reliability scores describe the past. See{' '}
        <Link href="/guarantees" className="text-[var(--l-cyan)] hover:underline">
          bonded APIs
        </Link>
        .
      </>
    ),
  },
  {
    title: 'No advice',
    body: `Nothing on ${BRAND} is financial, legal or tax advice. You decide what your agents do and which APIs they pay.`,
  },
  {
    title: 'Eligibility',
    body: 'You must be able to form a binding contract and use the service lawfully where you live.',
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
    body: 'The guarantee contracts (GuaranteeRegistry, BondVault, MonitorStaking, Settlement, DisputeCourt) have not been externally audited yet and run on Base Sepolia during the pilot. Posting a bond is your choice and at your risk. Contract code is public in our repository.',
  },
  {
    title: 'Third parties',
    body: 'Wallets, blockchains, monitors, arbitrators and marketplace services are run by others. We do not control them and are not responsible for their availability, fees or conduct.',
  },
  {
    title: 'Email and Google sign-in',
    body: 'If you sign in with Google, an email or a wallet through Privy (privy.io), Privy handles that sign-in, protects any wallet it makes for you and holds the email address. Privex Labs receives only the wallet address.',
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
    body: 'The service is provided as is. To the extent the law allows, we are not liable for indirect or consequential losses, lost profits, or losses from API outages, monitor errors, smart-contract behaviour or the actions of your agents, and our total liability is limited to what you paid us in the 12 months before the claim.',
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
      intro={<>Last updated 14 December 2026.</>}
      width="max-w-[780px]"
    >
      <div className="space-y-9">
        {SECTIONS.map((s) => (
          <section key={s.title}>
            <h2 className="text-[23px]">{s.title}</h2>
            <div className="mt-2 text-[16px] leading-relaxed text-[var(--l-dim)]">{s.body}</div>
          </section>
        ))}
      </div>
    </PublicPage>
  );
}
