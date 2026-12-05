import { EyeOffIcon, FingerprintIcon, KeyRoundIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '@/components/brand/logo';

const POINTS = [
  { icon: <KeyRoundIcon />, text: 'API keys are shown once and stored only as hashes.' },
  { icon: <FingerprintIcon />, text: 'Two-factor authentication, enforced by our API.' },
  { icon: <EyeOffIcon />, text: 'Your prompts are not stored unless you opt in.' },
];

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <Link href="/" aria-label="Erica CFO Labs home" className="w-fit">
          <Logo />
        </Link>
        <main className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-sm">{children}</div>
        </main>
      </div>
      <aside className="relative hidden overflow-hidden border-l border-white/[0.06] bg-white/[0.015] lg:flex lg:flex-col lg:justify-end lg:p-14">
        <div className="dot-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_80%_70%_at_70%_20%,black,transparent)]" />
        <div className="pointer-events-none absolute -top-24 -right-24 size-[480px] rounded-full bg-nacre opacity-[0.16] blur-[110px]" />
        <div className="relative max-w-md">
          <p className="text-3xl leading-tight font-semibold tracking-[-0.03em]">
            One key for <span className="text-nacre">every model</span> — and nothing about it you
            have to take on faith.
          </p>
          <ul className="mt-10 space-y-4">
            {POINTS.map((p) => (
              <li key={p.text} className="flex items-start gap-3 text-sm text-muted-foreground">
                <span className="mt-0.5 text-nacre-aqua [&_svg]:size-4" aria-hidden>
                  {p.icon}
                </span>
                {p.text}
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
