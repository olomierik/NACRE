import {
  BOND_FEE_BPS_PER_YEAR,
  COVERED_VOLUME_FEE_BPS,
  DISPUTE_FEE_MICROS,
  MONITORING_PLAN_MICROS,
  PLAN_FEATURES,
  PRO_MONTHLY_MICROS,
} from '@aetherpay/core';
import { Check } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Pricing' };

const SKILLS = [
  {
    label: 'Use skills',
    price: 'Per use',
    text: 'Each skill shows its price. Most start with free tries, and a failed run is free.',
    href: '/skills',
    go: 'Browse skills',
  },
  {
    label: 'Sell skills',
    price: 'You keep 85%',
    text: 'Listing and testing are free. We take 15% of a paid use and nothing otherwise.',
    href: '/go/skills',
    go: 'Sell a skill',
  },
  {
    label: 'Connect Claude',
    price: 'Free',
    text: 'The connector costs nothing. You only pay for the skills Claude uses for you.',
    href: '/go/connect',
    go: 'Connect Claude',
  },
];

export default function Pricing() {
  const pro = (Number(PRO_MONTHLY_MICROS) / 1e6).toFixed(0);
  const plans = [
    {
      id: 'FREE' as const,
      name: 'Free',
      price: '$0',
      per: 'forever',
      cta: { href: '/go/overview', label: 'Start free' },
    },
    {
      id: 'PRO' as const,
      name: 'Pro',
      price: `$${pro}`,
      per: 'per month, in USDC',
      cta: { href: '/go/plan', label: 'Upgrade to Pro' },
    },
  ];
  return (
    <PublicPage
      label="Pricing"
      title="Pay for what you use"
      intro="Skills are priced per use and paid from a balance you top up with USDC. There is no card and no subscription to cancel."
    >
      <div className="grid gap-4 md:grid-cols-3">
        {SKILLS.map((s) => (
          <Link key={s.label} href={s.href} className="panel lift flex flex-col p-7">
            <span className="hud-label">{s.label}</span>
            <span className="mt-3 block font-[family-name:var(--font-display)] text-[32px] leading-tight font-[350] tracking-[-0.02em]">
              {s.price}
            </span>
            <span className="mt-3 mb-6 block leading-relaxed text-[var(--l-dim)]">{s.text}</span>
            <span className="mt-auto text-[var(--l-cyan)]">{s.go} →</span>
          </Link>
        ))}
      </div>

      <h2 className="mt-20 text-[34px] leading-tight">Plans for agent spending limits</h2>
      <p className="mt-3 max-w-[60ch] text-[17px] text-[var(--l-dim)]">
        For teams whose AI agents pay for APIs. Pro is paid from your own wallet, on Base or
        Arbitrum, and each payment adds whole months.
      </p>
      <div className="mt-8 grid gap-4 md:grid-cols-2">
        {plans.map((p) => (
          <div
            key={p.id}
            className={`panel flex flex-col p-8 ${p.id === 'PRO' ? 'bg-[var(--l-raised)]' : ''}`}
          >
            <p className="text-lg">{p.name}</p>
            <p className="mt-3 flex items-baseline gap-2.5">
              <span className="font-[family-name:var(--font-display)] text-[56px] leading-none font-[350] tracking-[-0.03em]">
                {p.price}
              </span>
              <span className="text-[var(--l-dim)]">{p.per}</span>
            </p>
            <ul className="mt-7 mb-8 space-y-2.5 text-[15px]">
              {PLAN_FEATURES[p.id].map((f) => (
                <li key={f} className="flex gap-2.5">
                  <Check className="mt-1 size-4 shrink-0 text-[var(--l-green)]" aria-hidden />
                  {f}
                </li>
              ))}
            </ul>
            <Link
              href={p.cta.href}
              className={`btn mt-auto w-full ${p.id === 'PRO' ? 'btn-solid' : 'btn-line'}`}
            >
              {p.cta.label}
            </Link>
          </div>
        ))}
      </div>

      <h2 className="mt-20 text-[34px] leading-tight">Bonded API pilot</h2>
      <p className="mt-3 max-w-[60ch] text-[17px] text-[var(--l-dim)]">
        Everything is free while the pilot runs on a test network. Buyers will never pay. Sellers
        would later pay these fees:
      </p>
      <dl className="mt-8 divide-y divide-[var(--l-line)] border-y border-[var(--l-line)]">
        {[
          [
            `${(COVERED_VOLUME_FEE_BPS / 100).toFixed(2)}%`,
            'of payments to a bonded endpoint, at the close of each hour',
          ],
          [`${String(BOND_FEE_BPS_PER_YEAR / 100)}% a year`, 'on the locked bond, charged monthly'],
          [
            `$${String(Number(MONITORING_PLAN_MICROS) / 1e6)} a month`,
            'per endpoint for monitoring: alerts and detailed dashboards',
          ],
          [
            `$${String(Number(DISPUTE_FEE_MICROS) / 1e6)}`,
            'per dispute, paid by the side that loses',
          ],
        ].map(([price, what]) => (
          <div key={what} className="grid gap-1 py-4 sm:grid-cols-[180px_1fr]">
            <dt className="font-mono">{price}</dt>
            <dd className="text-[var(--l-dim)]">{what}</dd>
          </div>
        ))}
      </dl>
    </PublicPage>
  );
}
