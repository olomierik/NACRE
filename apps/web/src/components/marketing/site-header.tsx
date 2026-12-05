'use client';

import { MenuIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';

const NAV = [
  { href: '/#features', label: 'Product' },
  { href: '/#pearl', label: 'Why it’s cheaper' },
  { href: '/marketplace', label: 'GPU marketplace' },
  { href: '/pool', label: 'Mining pool' },
  { href: '/#security', label: 'Security' },
  { href: '/#roadmap', label: 'Roadmap' },
  { href: '/#faq', label: 'FAQ' },
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-background/70 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          href="/"
          aria-label="Erica CFO Labs home"
          className="shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Logo />
        </Link>
        {/* The full link row needs about 1200px; narrower screens use the menu. */}
        <nav
          aria-label="Main"
          className="hidden items-center gap-6 text-sm whitespace-nowrap text-muted-foreground xl:flex"
        >
          {NAV.map((n) => (
            <a key={n.href} href={n.href} className="transition hover:text-foreground">
              {n.label}
            </a>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
            <Link href="/dashboard">Open the app</Link>
          </Button>
          <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild size="sm" variant="nacre" className="hidden sm:inline-flex">
            <Link href="/signup">Get API key</Link>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="xl:hidden"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            aria-controls="site-menu"
            onClick={() => {
              setOpen((o) => !o);
            }}
          >
            {open ? <XIcon /> : <MenuIcon />}
          </Button>
        </div>
      </div>
      {open && (
        <div
          id="site-menu"
          className="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-white/[0.06] bg-background xl:hidden"
        >
          <nav aria-label="Main" className="mx-auto grid max-w-6xl gap-1 px-4 py-4 sm:px-6">
            {NAV.map((n) => (
              <a
                key={n.href}
                href={n.href}
                onClick={close}
                className="rounded-lg px-3 py-2.5 text-sm text-muted-foreground transition hover:bg-white/[0.04] hover:text-foreground"
              >
                {n.label}
              </a>
            ))}
            <div className="mt-3 grid gap-2 border-t border-white/[0.06] pt-4 sm:hidden">
              <Button asChild variant="outline">
                <Link href="/dashboard" onClick={close}>
                  Open the app
                </Link>
              </Button>
              <Button asChild variant="ghost">
                <Link href="/login" onClick={close}>
                  Sign in
                </Link>
              </Button>
              <Button asChild variant="nacre">
                <Link href="/signup" onClick={close}>
                  Get API key
                </Link>
              </Button>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
