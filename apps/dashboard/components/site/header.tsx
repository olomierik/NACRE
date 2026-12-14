'use client';

import { BRAND } from '@aetherpay/core/brand';
import { ChevronDown, Menu, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ConnectWallet } from '@/components/connect-wallet';
import { LinkPending } from '@/components/link-pending';
import { LogoMark } from '@/components/logo-mark';
import { SITE_MENUS } from '@/lib/site-links';
import { cn } from '@/lib/utils';
import { PRIVY } from '@/lib/wallet-options';

/** Opens the app: straight in when signed in, otherwise the Privy sign-in. */
export function OpenApp({
  signedIn,
  className = 'btn btn-solid',
  label = 'Open app',
}: {
  signedIn: boolean;
  className?: string;
  label?: string;
}) {
  return signedIn ? (
    <Link href="/projects" className={className}>
      {label}
    </Link>
  ) : (
    <ConnectWallet direct={PRIVY} label={label} className={className} />
  );
}

/** Top menu of the public pages. On phones the links fold into one sheet. */
export function SiteHeader({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const [menu, setMenu] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const bar = useRef<HTMLElement>(null);

  useEffect(() => {
    setMenu(null);
    setSheet(false);
  }, [pathname]);
  useEffect(() => {
    if (!menu && !sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenu(null);
      setSheet(false);
    };
    const onPointer = (e: PointerEvent) => {
      if (!bar.current?.contains(e.target as Node)) setMenu(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [menu, sheet]);

  return (
    <header
      ref={bar}
      className="sticky top-0 z-40 border-b border-[var(--l-line)] bg-[#05090b]/90 pt-[env(safe-area-inset-top)] backdrop-blur-md"
    >
      <div className="wrap flex h-16 items-center gap-6">
        <Link href="/" className="flex items-center gap-2.5 text-[17px] font-medium">
          <LogoMark className="size-6 text-[var(--l-cyan)]" aria-hidden />
          {BRAND}
        </Link>
        <nav aria-label="Site" className="hidden items-center gap-1 text-[15px] md:flex">
          {SITE_MENUS.map((m) =>
            'href' in m ? (
              <Link
                key={m.label}
                href={m.href}
                aria-current={pathname === m.href ? 'page' : undefined}
                className="flex items-center gap-1.5 rounded-full px-3 py-2 text-[var(--l-dim)] hover:text-[var(--l-text)] aria-[current]:text-[var(--l-text)]"
              >
                {m.label}
                <LinkPending className="text-[var(--l-cyan)]" />
              </Link>
            ) : (
              <div key={m.label} className="relative">
                <button
                  type="button"
                  aria-expanded={menu === m.label}
                  onClick={() => {
                    setMenu(menu === m.label ? null : m.label);
                  }}
                  className="flex items-center gap-1 rounded-full px-3 py-2 text-[var(--l-dim)] hover:text-[var(--l-text)]"
                >
                  {m.label}
                  <ChevronDown
                    className={cn('size-4 transition-transform', menu === m.label && 'rotate-180')}
                    aria-hidden
                  />
                </button>
                {menu === m.label ? (
                  <div className="absolute top-full left-0 mt-2 w-80 rounded-2xl border border-[var(--l-line)] bg-[var(--l-raised)] p-2 shadow-2xl">
                    {m.links.map((l) => (
                      <Link
                        key={l.label}
                        href={l.href}
                        className="block rounded-xl px-3 py-2.5 hover:bg-white/[0.05]"
                      >
                        <span className="flex items-center gap-2">
                          {l.label}
                          <LinkPending className="text-[var(--l-cyan)]" />
                        </span>
                        <span className="mt-0.5 block text-[13px] text-[var(--l-dim)]">
                          {l.text}
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            ),
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <span
            className="contents"
            onPointerDown={() => {
              setMenu(null);
            }}
          >
            <OpenApp signedIn={signedIn} className="btn btn-solid btn-small" />
          </span>
          {/* Signed in on a phone, the tab bar has the menu. */}
          {signedIn ? null : (
            <button
              type="button"
              aria-label={sheet ? 'Close menu' : 'Open menu'}
              aria-expanded={sheet}
              onClick={() => {
                setSheet(!sheet);
              }}
              className="flex size-11 items-center justify-center rounded-full md:hidden"
            >
              {sheet ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          )}
        </div>
      </div>
      {sheet ? (
        <nav
          aria-label="Site"
          className="absolute inset-x-0 top-full max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-b border-[var(--l-line)] bg-[#05090b] px-5 py-4 md:hidden"
        >
          {SITE_MENUS.map((m) =>
            'href' in m ? (
              <Link key={m.label} href={m.href} className="block py-3 text-lg">
                {m.label}
              </Link>
            ) : (
              <div key={m.label} className="py-2">
                <p className="text-sm text-[var(--l-dim)]">{m.label}</p>
                {m.links.map((l) => (
                  <Link key={l.label} href={l.href} className="block py-2.5 text-lg">
                    {l.label}
                  </Link>
                ))}
              </div>
            ),
          )}
        </nav>
      ) : null}
    </header>
  );
}
