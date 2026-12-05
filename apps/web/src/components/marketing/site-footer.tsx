import Link from 'next/link';
import { Logo } from '@/components/brand/logo';
import { publicEnv } from '@/env';

const COLUMNS = [
  {
    title: 'Product',
    links: [
      { href: '/#features', label: 'Features' },
      { href: '/#pearl', label: 'Pricing model' },
      { href: '/#roadmap', label: 'Roadmap' },
      { href: '/signup', label: 'Get an API key' },
    ],
  },
  {
    title: 'Trust',
    links: [
      { href: '/#security', label: 'Security' },
      { href: '/legal/privacy', label: 'Privacy policy' },
      { href: '/legal/terms', label: 'Terms of service' },
      // Only shown once a real status page exists (no placeholder uptime claims).
      ...(publicEnv.NEXT_PUBLIC_STATUS_URL
        ? [{ href: publicEnv.NEXT_PUBLIC_STATUS_URL, label: 'System status' }]
        : []),
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-white/[0.06]">
      <div className="mx-auto grid max-w-6xl gap-10 px-6 py-14 sm:grid-cols-[1.5fr_1fr_1fr]">
        <div className="space-y-3">
          <Logo />
          <p className="max-w-xs text-sm text-muted-foreground">
            Run AI. Mine Pearl. Keep it yours. An AI API, GPU marketplace, mining pool and
            non-custodial wallet, built on Pearl.
          </p>
        </div>
        {COLUMNS.map((c) => (
          <div key={c.title}>
            <h2 className="mb-3 text-sm font-medium">{c.title}</h2>
            <ul className="space-y-2 text-sm text-muted-foreground">
              {c.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="transition hover:text-foreground">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto max-w-6xl px-6 pb-10 text-xs text-muted-foreground/80">
        © {new Date().getFullYear()} Erica CFO Labs. Provider and model names are trademarks of
        their respective owners and are used only to describe compatibility.
      </div>
    </footer>
  );
}
