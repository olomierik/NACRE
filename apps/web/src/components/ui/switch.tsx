'use client';

import { cn } from '@/lib/utils';

/** Accessible on/off switch (button with role="switch"). */
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  id,
  'aria-describedby': describedBy,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  disabled?: boolean;
  id?: string;
  'aria-describedby'?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => {
        onCheckedChange(!checked);
      }}
      className={cn(
        'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-white/10 transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50',
        checked ? 'bg-nacre-aqua/80' : 'bg-white/[0.08]',
      )}
    >
      <span
        className={cn(
          'inline-block size-4 rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-5' : 'translate-x-1',
        )}
      />
    </button>
  );
}
