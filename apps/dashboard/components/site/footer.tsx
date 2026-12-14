import { BRAND } from '@aetherpay/core/brand';
import Link from 'next/link';
import { LogoMark } from '@/components/logo-mark';
import { SITE_MENUS } from '@/lib/site-links';

const LEGAL = [
  ['/pricing', 'Pricing'],
  ['/terms', 'Terms'],
  ['/privacy', 'Privacy'],
] as const;

export function SiteFooter() {
  return (
    <footer className="border-t border-[var(--l-line)] text-sm">
      <div className="wrap grid gap-10 py-14 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr_1fr]">
        <div>
          <p className="flex items-center gap-2.5 text-base font-medium">
            <LogoMark className="size-6 text-[var(--l-cyan)]" aria-hidden />
            {BRAND}
          </p>
          <p className="mt-4 max-w-64 text-[var(--l-dim)]">
            AI skills, tested before you pay. Your wallet keys stay with you.
          </p>
        </div>
        {SITE_MENUS.map((m) =>
          'links' in m ? (
            <div key={m.label}>
              <p>{m.label}</p>
              <ul className="mt-3 space-y-2.5 text-[var(--l-dim)]">
                {m.links.map((l) => (
                  <li key={l.label}>
                    <Link href={l.href} className="hover:text-[var(--l-text)]">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null,
        )}
        <div>
          <p>Legal</p>
          <ul className="mt-3 space-y-2.5 text-[var(--l-dim)]">
            {LEGAL.map(([href, label]) => (
              <li key={href}>
                <Link href={href} className="hover:text-[var(--l-text)]">
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="wrap border-t border-[var(--l-line)] py-6 text-[13px] text-[var(--l-dim)]">
        © {new Date().getFullYear()} {BRAND}. Claude is a trademark of Anthropic, which does not run
        or endorse this site.
      </div>
    </footer>
  );
}
