import Link from 'next/link';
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
  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-background/70 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link
          href="/"
          aria-label="Erica CFO Labs home"
          className="rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Logo />
        </Link>
        <nav
          aria-label="Main"
          className="hidden items-center gap-7 text-sm text-muted-foreground md:flex"
        >
          {NAV.map((n) => (
            <a key={n.href} href={n.href} className="transition hover:text-foreground">
              {n.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" size="sm">
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild size="sm" variant="nacre">
            <Link href="/signup">Get API key</Link>
          </Button>
        </div>
      </div>
    </header>
  );
}
