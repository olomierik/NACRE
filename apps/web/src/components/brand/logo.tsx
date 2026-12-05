import { useId } from 'react';
import { cn } from '@/lib/utils';

/** Nacre mark: layered pearl arcs. Pure SVG, no external assets. */
export function LogoMark({ className }: { className?: string }) {
  // Unique per instance: with a shared id, a copy inside a hidden element (the desktop
  // sidebar on phones) holds the gradient, and browsers don't paint it from there.
  const gradient = `nacre-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const fill = `url(#${gradient})`;
  return (
    <svg viewBox="0 0 32 32" className={cn('size-7', className)} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f5c6d6" />
          <stop offset="38%" stopColor="#c9b8f5" />
          <stop offset="72%" stopColor="#9ee6e6" />
          <stop offset="100%" stopColor="#bdf2d0" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="14" fill={fill} opacity="0.18" />
      <circle cx="16" cy="16" r="14" fill="none" stroke={fill} strokeWidth="1.5" />
      <path
        d="M6.5 19.5c2.6-6.5 8.4-10 15.5-9.4M8.6 23.4c2.4-4.6 6.6-7.2 11.8-7"
        fill="none"
        stroke={fill}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="21" cy="21" r="2.6" fill={fill} />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LogoMark />
      <span className="whitespace-nowrap text-[17px] font-semibold tracking-tight">
        Erica CFO Labs
      </span>
    </span>
  );
}
