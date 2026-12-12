import { BRAND, PLAN_FEATURES, PRO_MONTHLY_MICROS } from '@aetherpay/core';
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
          cancel. Each payment adds whole months. {BRAND} never holds your trading funds.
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
        <p className="font-medium text-[var(--l-text)]">On-chain vault fee</p>
        <p className="mt-1">
          Vault contracts you deploy from your desk can include a small swap fee (at most 0.30%,
          written into the contract and shown before you deploy). Paper trading, backtests, the
          marketplace and the MCP server&rsquo;s public tools are free.
        </p>
      </div>
    </PublicPage>
  );
}
