'use client';

import {
  ActivityIcon,
  BanknoteIcon,
  BarChart3Icon,
  BookOpenIcon,
  BoxesIcon,
  CpuIcon,
  CreditCardIcon,
  GaugeIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MessageSquareCodeIcon,
  PlugZapIcon,
  ReceiptIcon,
  ScrollTextIcon,
  ServerIcon,
  ShieldIcon,
  TagIcon,
  UsersIcon,
  WalletIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { Logo } from '@/components/brand/logo';
import { Badge } from '@/components/ui/badge';
import { publicEnv } from '@/env';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  soon?: boolean;
  /** Full page load, so the route's own security headers (the wallet's strict CSP) apply. */
  fullLoad?: boolean;
}

const NAV: { title?: string; items: NavItem[] }[] = [
  {
    items: [
      { href: '/dashboard', label: 'Overview', icon: <LayoutDashboardIcon /> },
      { href: '/dashboard/keys', label: 'API keys', icon: <KeyRoundIcon /> },
      { href: '/dashboard/provider-keys', label: 'Provider keys', icon: <PlugZapIcon /> },
      { href: '/dashboard/models', label: 'Models', icon: <BoxesIcon /> },
      { href: '/dashboard/playground', label: 'Playground', icon: <MessageSquareCodeIcon /> },
      { href: '/dashboard/usage', label: 'Usage', icon: <BarChart3Icon /> },
      { href: '/dashboard/billing', label: 'Billing', icon: <CreditCardIcon /> },
      { href: '/dashboard/wallet', label: 'Wallet', icon: <WalletIcon />, fullLoad: true },
      { href: '/dashboard/miner', label: 'Miner', icon: <CpuIcon /> },
    ],
  },
  {
    title: 'Settings',
    items: [
      { href: '/dashboard/settings/security', label: 'Security', icon: <ShieldIcon /> },
      { href: '/dashboard/docs', label: 'Docs', icon: <BookOpenIcon /> },
    ],
  },
];

const ADMIN_NAV: { title?: string; items: NavItem[] } = {
  title: 'Admin',
  items: [
    { href: '/dashboard/admin', label: 'Console', icon: <GaugeIcon /> },
    { href: '/dashboard/admin/providers', label: 'Providers', icon: <ServerIcon /> },
    { href: '/dashboard/admin/models', label: 'Models & prices', icon: <TagIcon /> },
    { href: '/dashboard/admin/accounts', label: 'Accounts', icon: <UsersIcon /> },
    { href: '/dashboard/admin/miners', label: 'Miners', icon: <HardDriveIcon /> },
    { href: '/dashboard/admin/payouts', label: 'Payouts', icon: <BanknoteIcon /> },
    { href: '/dashboard/admin/listing-fees', label: 'Listing fees', icon: <ReceiptIcon /> },
    { href: '/dashboard/admin/audit', label: 'Audit log', icon: <ScrollTextIcon /> },
  ],
};

export function Sidebar({
  email,
  isAdmin = false,
  className,
  onNavigate,
}: {
  email: string | undefined;
  /** Shows the admin section (the API enforces access; this only hides the links). */
  isAdmin?: boolean;
  className?: string;
  /** Called when a link is followed (the mobile drawer closes itself). */
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();

  async function signOut() {
    await createClient().auth.signOut();
    router.replace('/');
    router.refresh();
  }

  return (
    <aside
      className={cn(
        'flex h-full w-64 shrink-0 flex-col border-r border-white/[0.06] bg-white/[0.012] px-3 py-5',
        className,
      )}
    >
      <Link
        href="/dashboard"
        className="mb-8 px-3"
        aria-label="Dashboard home"
        onClick={() => onNavigate?.()}
      >
        <Logo />
      </Link>
      <nav aria-label="Dashboard" className="flex-1 space-y-6">
        {(isAdmin ? [...NAV, ADMIN_NAV] : NAV).map((group, gi) => (
          <div key={gi}>
            {group.title && (
              <p className="mb-2 px-3 text-[11px] font-medium tracking-widest text-muted-foreground/70 uppercase">
                {group.title}
              </p>
            )}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active =
                  pathname === item.href ||
                  (item.href !== '/dashboard' &&
                    item.href !== '/dashboard/admin' &&
                    pathname.startsWith(`${item.href}/`));
                const base =
                  'flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition [&_svg]:size-4';
                const activeCls = 'bg-white/[0.07] text-foreground';
                const idleCls = 'text-muted-foreground hover:bg-white/[0.04] hover:text-foreground';
                return (
                  <li key={item.href}>
                    {item.soon ? (
                      <span
                        className={cn(base, 'cursor-not-allowed text-muted-foreground/50')}
                        aria-disabled="true"
                      >
                        {item.icon}
                        <span className="flex-1">{item.label}</span>
                        <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                          Soon
                        </Badge>
                      </span>
                    ) : item.fullLoad ? (
                      <a
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn(base, active ? activeCls : idleCls)}
                      >
                        {item.icon}
                        {item.label}
                      </a>
                    ) : (
                      <Link
                        href={item.href}
                        onClick={() => onNavigate?.()}
                        aria-current={active ? 'page' : undefined}
                        className={cn(base, active ? activeCls : idleCls)}
                      >
                        {item.icon}
                        {item.label}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="mt-6 border-t border-white/[0.06] px-3 pt-4">
        <p className="truncate text-sm" title={email}>
          {email ?? '…'}
        </p>
        {publicEnv.NEXT_PUBLIC_STATUS_URL && (
          <a
            href={publicEnv.NEXT_PUBLIC_STATUS_URL}
            target="_blank"
            rel="noreferrer"
            className="mt-2 flex items-center gap-2 text-sm text-muted-foreground transition hover:text-foreground"
          >
            <ActivityIcon className="size-4" /> System status
          </a>
        )}
        <button
          type="button"
          onClick={() => void signOut()}
          className="mt-2 flex items-center gap-2 text-sm text-muted-foreground transition hover:text-foreground"
        >
          <LogOutIcon className="size-4" /> Sign out
        </button>
      </div>
    </aside>
  );
}
