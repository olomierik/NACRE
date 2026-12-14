'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

/** Runs the animations inside it only while it is on screen, to keep slower computers quick. */
export function Scene({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver(([entry]) => {
      el.toggleAttribute('data-play', entry?.isIntersecting ?? false);
    });
    seen.observe(el);
    return () => {
      seen.disconnect();
    };
  }, []);
  return (
    <div ref={ref} className={cn('scene', className)}>
      {children}
    </div>
  );
}
