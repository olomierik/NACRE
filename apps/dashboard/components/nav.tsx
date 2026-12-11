'use client';

import {
  Activity,
  BadgeCheck,
  Bot,
  KeyRound,
  LayoutDashboard,
  Route,
  Settings,
  ShieldCheck,
  Vault,
  Webhook,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

const ITEMS = [
  { href: '', label: 'Overview', icon: LayoutDashboard },
  { href: '/transactions', label: 'Transactions', icon: Activity },
  { href: '/agents', label: 'Agents', icon: Bot },
  { href: '/vaults', label: 'Vaults', icon: Vault },
  { href: '/approvals', label: 'Approvals', icon: BadgeCheck },
  { href: '/policies', label: 'Policies', icon: ShieldCheck },
  { href: '/keys', label: 'API keys', icon: KeyRound },
  { href: '/webhooks', label: 'Webhooks', icon: Webhook },
  { href: '/facilitators', label: 'Facilitators', icon: Route },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function ProjectNav({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  const base = `/projects/${projectId}`;
  return (
    <nav aria-label="Project" className="flex gap-1 overflow-x-auto md:flex-col">
      {ITEMS.map((item) => {
        const href = base + item.href;
        const active = item.href === '' ? pathname === base : pathname.startsWith(href);
        return (
          <Link
            key={item.label}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground',
              active && 'bg-muted font-medium text-foreground',
            )}
          >
            <item.icon className="size-4" aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
