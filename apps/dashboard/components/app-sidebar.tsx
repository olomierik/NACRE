'use client';

import { BRAND } from '@aetherpay/core/brand';
import { DESK_SECTIONS, type DeskKey } from '@/lib/desk';
import {
  Activity,
  BadgeCheck,
  BellRing,
  Bot,
  ChevronDown,
  Code2,
  CreditCard,
  FolderKanban,
  Home,
  HandCoins,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Lock,
  Menu,
  Route,
  Plug,
  Settings,
  Sparkles,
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
import { InstallApp } from '@/components/install-app';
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
  { href: '/skills', label: 'Skills marketplace', icon: Sparkles },
  { href: '/guarantees', label: 'Bonded APIs', icon: Landmark },
  { href: '/payouts', label: 'Payouts', icon: HandCoins },
  { href: '/services', label: 'API marketplace', icon: Store },
  { href: '/leaderboard', label: 'Agent leaderboard', icon: Trophy },
  { href: '/developers', label: 'Developers', icon: Code2 },
  { href: '/pricing', label: 'Pricing', icon: Tag },
];

const FOOTER: { href: string; label: string }[] = [
  { href: '/status', label: 'Status' },
  { href: '/stats', label: 'Stats' },
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy' },
];

/** Project sections; `key` is the path after /projects/<id>. */
const ICONS: Record<DeskKey, Item['icon']> = {
  '': LayoutDashboard,
  vaults: Vault,
  guarantees: Landmark,
  connect: Plug,
  skills: Sparkles,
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
        'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[#b4c4c8] transition-colors hover:bg-white/[0.05] hover:text-white',
        active && 'bg-[#5fdcec]/10 font-medium text-white shadow-[inset_2px_0_0_#5fdcec]',
      )}
    >
      <item.icon className="size-4 shrink-0" aria-hidden />
      <span className="flex-1 truncate">{item.label}</span>
      <LinkPending className="text-[#5fdcec]" />
      {locked ? <Lock className="size-3 text-[#74878d]" aria-label="Connect a wallet" /> : null}
    </Link>
  );
}

/** Links into the project that is open, or the last one, or sign-in. */
function useDeskLinks(signedIn: boolean) {
  const pathname = usePathname();
  const desk = useDeskProject();
  const openId = /^\/projects\/([^/]+)/.exec(pathname)?.[1];
  // Outside a project, the desk links keep pointing at the last one opened.
  const projectId = openId ?? desk?.id;
  const projectName = desk?.id === projectId ? desk?.name : undefined;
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
  return { pathname, projectName, deskHref, deskActive };
}

function Panel({ account, signOut }: SidebarProps) {
  const signedIn = account !== null;
  const { pathname, projectName, deskHref, deskActive } = useDeskLinks(signedIn);
  const inDev = DEV.some((d) => deskActive(d.key));
  const [devOpen, setDevOpen] = useState(inDev);
  useEffect(() => {
    if (inDev) setDevOpen(true);
  }, [inDev]);

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto overscroll-contain px-3 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
      <Link href="/" className="flex items-center gap-2.5 px-2 text-[17px] font-medium text-white">
        <LogoMark className="size-6 text-[#5fdcec]" aria-hidden />
        {BRAND}
      </Link>

      <div className="px-1">
        {signedIn ? (
          <form action={signOut} className="rounded-lg border border-white/10 bg-white/[0.03] p-3">
            <p className="text-[13px] text-[#93a5aa]">Connected</p>
            <p className="mt-1 truncate font-mono text-sm text-white" title={account}>
              {WALLET.test(account) ? `${account.slice(0, 6)}…${account.slice(-4)}` : account}
            </p>
            <button className="mt-2 text-xs text-[#93a5aa] underline-offset-2 hover:text-white hover:underline">
              Disconnect
            </button>
          </form>
        ) : (
          <ConnectWallet
            next={pathname.startsWith('/signin') ? undefined : pathname}
            className="btn btn-solid w-full"
          />
        )}
      </div>

      <nav aria-label="Explore" className="space-y-0.5">
        <p className="px-3 pb-1 text-[13px] text-[#74878d]">Explore</p>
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
        <p className="flex items-center justify-between px-3 pb-1 text-[13px] text-[#74878d]">
          <span className="truncate">{projectName ?? 'Your desk'}</span>
          {signedIn ? null : <span>wallet needed</span>}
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
          className="flex w-full items-center justify-between px-3 pb-1 text-[13px] text-[#74878d] hover:text-[#b4c4c8]"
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

      <div className="mt-auto">
        <InstallApp variant="row" />
      </div>
      <div className="space-y-2 px-3">
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#93a5aa]">
          {FOOTER.map((f) => (
            <Link key={f.href} href={f.href} className="hover:text-white">
              {f.label}
            </Link>
          ))}
        </p>
        <p className="text-[11px] leading-relaxed text-[#74878d]">
          Your keys stay in your wallet. Prepaid skill credit is held by {BRAND} until you use it.
        </p>
      </div>
    </div>
  );
}

const tab =
  'relative flex h-16 min-w-0 flex-col items-center justify-center gap-1 text-[11px] text-[#93a5aa]';

/** The app's main places, under the thumb on phones. Everything else is in the menu. */
function TabBar({ signedIn, onMenu }: { signedIn: boolean; onMenu: () => void }) {
  const { pathname, deskHref, deskActive } = useDeskLinks(signedIn);
  const tabs = [
    { label: 'Home', icon: Home, href: '/', active: pathname === '/' },
    {
      label: 'Skills',
      icon: Sparkles,
      href: '/skills',
      active: pathname.startsWith('/skills'),
    },
    { label: 'Vaults', icon: Vault, href: deskHref('vaults'), active: deskActive('vaults') },
    {
      label: 'Approvals',
      icon: BadgeCheck,
      href: deskHref('approvals'),
      active: deskActive('approvals'),
    },
  ];
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-white/[0.08] bg-[#070c0e] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
    >
      {tabs.map((t) => (
        <Link
          key={t.label}
          href={t.href}
          aria-current={t.active ? 'page' : undefined}
          className={cn(tab, t.active && 'font-medium text-[#5fdcec]')}
        >
          <t.icon className="size-5" aria-hidden />
          {t.label}
          <LinkPending className="absolute top-1.5 right-1/4 text-[#5fdcec]" />
        </Link>
      ))}
      <button type="button" onClick={onMenu} className={tab}>
        <Menu className="size-5" aria-hidden />
        Menu
      </button>
    </nav>
  );
}

/** On phones: the tab bar, the menu behind it and the offer to install. */
export function PhoneNav(props: SidebarProps) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  // The page behind the drawer stays where it is while the drawer scrolls.
  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, [open]);
  return (
    <>
      <InstallApp variant="card" />
      <TabBar
        signedIn={props.account !== null}
        onMenu={() => {
          setOpen(true);
        }}
      />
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
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-white/10 bg-[#070c0e]">
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => {
                setOpen(false);
              }}
              className="absolute top-[calc(0.75rem+env(safe-area-inset-top))] right-2 z-10 rounded-md p-2 text-[#93a5aa] hover:text-white"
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

/** The app's left sidebar (on phones: a title bar, tab bar and drawer). */
export function AppSidebar(props: SidebarProps) {
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 border-r border-white/[0.08] bg-[#070c0e] md:block">
        <Panel {...props} />
      </aside>
      <div className="sticky top-0 z-40 flex justify-center border-b border-white/[0.08] bg-[#070c0e] px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 md:hidden">
        <Link href="/" className="flex items-center gap-2 text-base font-medium text-white">
          <LogoMark className="size-5 text-[#5fdcec]" aria-hidden />
          {BRAND}
        </Link>
      </div>
      <PhoneNav {...props} />
    </>
  );
}
