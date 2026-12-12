'use client';

import { BRAND } from '@aetherpay/core/brand';
import { DESK_SECTIONS, type DeskKey } from '@/lib/desk';
import {
  Activity,
  BadgeCheck,
  BellRing,
  Bot,
  CandlestickChart,
  ChevronDown,
  Code2,
  CreditCard,
  FlaskConical,
  FolderKanban,
  Home,
  KeyRound,
  LayoutDashboard,
  Lock,
  Menu,
  Route,
  Settings,
  ShieldCheck,
  Store,
  Tag,
  Trophy,
  Vault,
  Webhook,
  X,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConnectWallet } from '@/components/connect-wallet';
import { useDeskProject } from '@/components/desk-context';
import { LinkPending } from '@/components/link-pending';
import { LogoMark } from '@/components/logo-mark';
import { cn } from '@/lib/utils';

interface Item {
  href: string;
  label: string;
  icon: LucideIcon;
}

const EXPLORE: Item[] = [
  { href: '/', label: 'Home', icon: Home },
  { href: '/markets', label: 'Live markets', icon: CandlestickChart },
  { href: '/backtest', label: 'Backtest', icon: FlaskConical },
  { href: '/services', label: 'API marketplace', icon: Store },
  { href: '/leaderboard', label: 'Agent leaderboard', icon: Trophy },
  { href: '/developers', label: 'Developers', icon: Code2 },
  { href: '/pricing', label: 'Pricing', icon: Tag },
];

const FOOTER: { href: string; label: string }[] = [
  { href: '/status', label: 'Status' },
  { href: '/stats', label: 'Stats' },
  { href: '/terms', label: 'Terms' },
  { href: '/risk', label: 'Risk' },
];

/** Project sections; `key` is the path after /projects/<id>. */
const ICONS: Record<DeskKey, Item['icon']> = {
  '': LayoutDashboard,
  vaults: Vault,
  transactions: Activity,
  approvals: BadgeCheck,
  alerts: BellRing,
  plan: CreditCard,
  agents: Bot,
  keys: KeyRound,
  policies: ShieldCheck,
  webhooks: Webhook,
  listings: Store,
  facilitators: Route,
  settings: Settings,
};

type DeskItem = Item & { key: string };
const DESK: DeskItem[] = DESK_SECTIONS.filter((d) => d.group === 'desk').map((d) => ({
  ...d,
  icon: ICONS[d.key],
}));
const DEV: DeskItem[] = DESK_SECTIONS.filter((d) => d.group === 'dev').map((d) => ({
  ...d,
  icon: ICONS[d.key],
}));

export interface SidebarProps {
  /** Checksummed wallet address (or dev email) when connected. */
  account: string | null;
  signOut: () => Promise<void>;
}

const WALLET = /^0x[0-9a-fA-F]{40}$/;

function NavLink({
  item,
  href,
  active,
  locked,
}: {
  item: Item;
  href: string;
  active: boolean;
  locked?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm text-[#a3abc8] transition-colors hover:bg-white/[0.05] hover:text-white',
        active && 'bg-[#22d3ee]/10 font-medium text-white shadow-[inset_2px_0_0_#22d3ee]',
      )}
    >
      <item.icon className="size-4 shrink-0" aria-hidden />
      <span className="flex-1 truncate">{item.label}</span>
      <LinkPending className="text-[#22d3ee]" />
      {locked ? <Lock className="size-3 text-[#5b6487]" aria-label="Connect a wallet" /> : null}
    </Link>
  );
}

function Panel({ account, signOut }: SidebarProps) {
  const pathname = usePathname();
  const desk = useDeskProject();
  const openId = /^\/projects\/([^/]+)/.exec(pathname)?.[1];
  // Outside a project, the desk links keep pointing at the last one opened.
  const projectId = openId ?? desk?.id;
  const projectName = desk?.id === projectId ? desk?.name : undefined;
  const signedIn = account !== null;
  const deskHref = (key: string) => {
    const target = projectId
      ? `/projects/${projectId}${key ? `/${key}` : ''}`
      : `/go/${key || 'overview'}`;
    return signedIn ? target : `/signin?next=${encodeURIComponent(target)}`;
  };
  const deskActive = (key: string) => {
    if (!projectId) return false;
    const base = `/projects/${projectId}`;
    return key === '' ? pathname === base : pathname.startsWith(`${base}/${key}`);
  };
  const inDev = DEV.some((d) => deskActive(d.key));
  const [devOpen, setDevOpen] = useState(inDev);
  useEffect(() => {
    if (inDev) setDevOpen(true);
  }, [inDev]);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto px-3 py-5">
      <Link
        href="/"
        className="flex items-center gap-2 px-2 font-mono text-sm font-semibold tracking-wider text-white"
      >
        <span className="flex size-7 items-center justify-center rounded-md border border-[#22d3ee]/40 bg-black/40">
          <LogoMark className="size-4 text-[#22d3ee]" aria-hidden />
        </span>
        {BRAND.toUpperCase()}
      </Link>

      <div className="px-1">
        {signedIn ? (
          <form action={signOut} className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
            <p className="text-[11px] tracking-wider text-[#8a93b2] uppercase">Connected</p>
            <p className="mt-1 truncate font-mono text-sm text-white" title={account}>
              {WALLET.test(account) ? `${account.slice(0, 6)}…${account.slice(-4)}` : account}
            </p>
            <button className="mt-2 text-xs text-[#8a93b2] underline-offset-2 hover:text-white hover:underline">
              Disconnect
            </button>
          </form>
        ) : (
          <ConnectWallet
            next={pathname.startsWith('/signin') ? undefined : pathname}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#22d3ee] px-4 py-2.5 text-sm font-semibold text-[#04060c] shadow-[0_0_24px_-6px_#22d3ee] transition-colors hover:bg-white"
          />
        )}
      </div>

      <nav aria-label="Explore" className="space-y-0.5">
        <p className="px-3 pb-1 text-[11px] tracking-wider text-[#5b6487] uppercase">Explore</p>
        {EXPLORE.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            href={item.href}
            active={item.href === '/' ? pathname === '/' : pathname.startsWith(item.href)}
          />
        ))}
      </nav>

      <nav aria-label="Your desk" className="space-y-0.5">
        <p className="flex items-center justify-between px-3 pb-1 text-[11px] tracking-wider text-[#5b6487] uppercase">
          <span className="truncate">{projectName ?? 'Your desk'}</span>
          {signedIn ? null : <span className="normal-case tracking-normal">wallet needed</span>}
        </p>
        {signedIn ? (
          <NavLink
            item={{ href: '/projects', label: 'Projects', icon: FolderKanban }}
            href="/projects"
            active={pathname === '/projects'}
          />
        ) : null}
        {DESK.map((item) => (
          <NavLink
            key={item.key || 'overview'}
            item={item}
            href={deskHref(item.key)}
            active={deskActive(item.key)}
            locked={!signedIn}
          />
        ))}
      </nav>

      <nav aria-label="Developer" className="space-y-0.5">
        <button
          type="button"
          aria-expanded={devOpen}
          onClick={() => {
            setDevOpen((o) => !o);
          }}
          className="flex w-full items-center justify-between px-3 pb-1 text-[11px] tracking-wider text-[#5b6487] uppercase hover:text-[#a3abc8]"
        >
          Developer
          <ChevronDown
            className={cn('size-3.5 transition-transform', devOpen && 'rotate-180')}
            aria-hidden
          />
        </button>
        {devOpen
          ? DEV.map((item) => (
              <NavLink
                key={item.key}
                item={item}
                href={deskHref(item.key)}
                active={deskActive(item.key)}
                locked={!signedIn}
              />
            ))
          : null}
      </nav>

      <div className="mt-auto space-y-2 px-3">
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#8a93b2]">
          {FOOTER.map((f) => (
            <Link key={f.href} href={f.href} className="hover:text-white">
              {f.label}
            </Link>
          ))}
        </p>
        <p className="text-[11px] leading-relaxed text-[#5b6487]">
          Non-custodial: your keys stay in your wallet. Prices are Chainlink oracle reads.
        </p>
      </div>
    </div>
  );
}

/** The site-wide left sidebar (drawer on small screens). Visible before connecting. */
export function AppSidebar(props: SidebarProps) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 border-r border-white/[0.08] bg-[#060913] md:block">
        <Panel {...props} />
      </aside>
      <div className="sticky top-0 z-40 flex items-center justify-between border-b border-white/[0.08] bg-[#060913] px-4 py-3 md:hidden">
        <Link href="/" className="font-mono text-sm font-semibold tracking-wider text-white">
          {BRAND.toUpperCase()}
        </Link>
        <button
          type="button"
          aria-label="Open menu"
          aria-expanded={open}
          onClick={() => {
            setOpen(true);
          }}
          className="rounded-md border border-white/15 p-1.5 text-white"
        >
          <Menu className="size-5" />
        </button>
      </div>
      {open ? (
        <div className="fixed inset-0 z-50 md:hidden">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/70"
            onClick={() => {
              setOpen(false);
            }}
          />
          <aside className="absolute inset-y-0 left-0 w-72 border-r border-white/10 bg-[#060913]">
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => {
                setOpen(false);
              }}
              className="absolute top-4 right-3 rounded-md p-1 text-[#8a93b2] hover:text-white"
            >
              <X className="size-5" />
            </button>
            <Panel {...props} />
          </aside>
        </div>
      ) : null}
    </>
  );
}
