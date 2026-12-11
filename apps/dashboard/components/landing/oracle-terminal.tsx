'use client';

import { useEffect, useState } from 'react';

export type TermLine = { t: 'cmd' | 'out' | 'ok' | 'dim'; text: string };

const COLOR: Record<TermLine['t'], string> = {
  cmd: 'text-[var(--l-text)]',
  out: 'text-[var(--l-cyan)]',
  ok: 'text-[var(--l-green)]',
  dim: 'text-[var(--l-dim)]',
};

/** Types out real oracle readings (rendered on the server) line by line, then repeats. */
export function OracleTerminal({ lines, title }: { lines: TermLine[]; title: string }) {
  const [shown, setShown] = useState(1);
  useEffect(() => {
    const id = window.setInterval(() => {
      setShown((n) => (n >= lines.length + 4 ? 1 : n + 1));
    }, 650);
    return () => {
      window.clearInterval(id);
    };
  }, [lines.length]);
  return (
    <div className="panel overflow-hidden shadow-[0_0_60px_-15px_rgba(34,211,238,0.35)]">
      <div className="flex items-center gap-1.5 border-b border-[var(--l-line)] px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-[#f87171]/70" />
        <span className="size-2.5 rounded-full bg-[#fbbf24]/70" />
        <span className="size-2.5 rounded-full bg-[#34d399]/70" />
        <span className="hud-label ml-3">{title}</span>
      </div>
      <div className="h-[320px] space-y-1 overflow-hidden p-4 font-mono text-[12px] leading-relaxed">
        {lines.slice(0, shown).map((l, i) => (
          <p key={`${String(i)}-${l.text}`} className={`slide-in break-all ${COLOR[l.t]}`}>
            {l.text}
          </p>
        ))}
        <span className="blink text-[var(--l-cyan)]">▌</span>
      </div>
    </div>
  );
}
