'use client';

import { Input } from '@/components/ui/input';

/** Six-digit one-time code input with the right mobile keyboard and autofill hints. */
export function TotpInput({
  value,
  onChange,
  id = 'totp',
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
  autoFocus?: boolean;
}) {
  return (
    <Input
      id={id}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6}"
      maxLength={6}
      autoFocus={autoFocus}
      placeholder="123456"
      value={value}
      onChange={(e) => {
        onChange(e.target.value.replace(/\D/g, '').slice(0, 6));
      }}
      className="h-12 text-center font-mono text-xl tracking-[0.5em]"
      required
    />
  );
}
