import {
  BOND_FEE_BPS_PER_YEAR,
  BRAND,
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
      title="Start free. Pay when your agents do real work."
      intro={
        <>
          Pro is paid in USDC from your own wallet, on Base or Arbitrum: no card, no subscription to
          cancel. Each payment adds whole months. {BRAND} never holds your funds or keys.
        </>
      }
      width="max-w-5xl"
    >
      <div className="grid gap-6 md:grid-cols-2">
        {plans.map((p) => (
          <div
            key={p.id}
            className={`panel p-7 ${p.id === 'PRO' ? 'border-[var(--l-cyan)]/60 shadow-[0_0_60px_-30px_var(--l-cyan)]' : ''}`}
          >
            <p className="hud-label">{p.name}</p>
            <p className="mt-3">
              <span className="font-mono text-5xl font-semibold">{p.price}</span>{' '}
              <span className="text-sm text-[var(--l-dim)]">{p.per}</span>
            </p>
            <ul className="mt-6 space-y-2 text-sm">
              {PLAN_FEATURES[p.id].map((f) => (
                <li key={f} className="flex gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-[var(--l-cyan)]" aria-hidden />
                  {f}
                </li>
              ))}
            </ul>
            <Link
              href={p.cta.href}
              className={`mt-7 inline-flex w-full justify-center rounded-lg px-4 py-2.5 text-sm font-semibold ${
                p.id === 'PRO'
                  ? 'bg-[var(--l-cyan)] text-[#04060c] hover:bg-white'
                  : 'border border-[var(--l-line)] hover:border-[var(--l-cyan)]'
              }`}
            >
              {p.cta.label}
            </Link>
          </div>
        ))}
      </div>
      <div className="panel mt-8 p-6 text-sm text-[var(--l-dim)]">
        <p className="font-medium text-[var(--l-text)]">Bonded guarantees</p>
        <p className="mt-1">
          Buyers never pay for guarantees: payouts and claims are free. Providers will pay the fees
          below once the pilot shows that bonded APIs win more agent calls; during the Base Sepolia
          pilot they are all off.
        </p>
        <ul className="mt-4 grid gap-2 sm:grid-cols-2">
          {[
            [
              `${(COVERED_VOLUME_FEE_BPS / 100).toFixed(2)}%`,
              'of payments to a bonded endpoint (covered volume), at each epoch close',
            ],
            [
              `${String(BOND_FEE_BPS_PER_YEAR / 100)}% a year`,
              'on the locked bond, charged monthly',
            ],
            [
              `$${String(Number(MONITORING_PLAN_MICROS) / 1e6)} a month`,
              'per endpoint for the monitoring plan: alerts and detailed dashboards',
            ],
            [
              `$${String(Number(DISPUTE_FEE_MICROS) / 1e6)}`,
              'per dispute, paid by the losing side',
            ],
          ].map(([price, what]) => (
            <li key={what} className="flex gap-2">
              <span className="w-28 shrink-0 font-mono text-[var(--l-text)]">{price}</span>
              <span>{what}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs">
          On-chain fees have hard upper limits written into the contracts. The marketplace, the
          reliability pages and the MCP server&rsquo;s public tools are free.
        </p>
      </div>
    </PublicPage>
  );
}
