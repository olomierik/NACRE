import { SKILL_BADGE_LABELS } from '@aetherpay/core';
import type { SkillView } from '@aetherpay/db';
import Link from 'next/link';
import { priceText } from '@/lib/price';

const BADGE: Record<SkillView['badge'], string> = {
  verified: 'bg-[var(--l-green)]/15 text-[var(--l-green)]',
  tested: 'bg-[var(--l-cyan)]/15 text-[var(--l-cyan)]',
  untested: 'bg-white/[0.07] text-[var(--l-dim)]',
  failing: 'bg-[var(--l-red)]/15 text-[var(--l-red)]',
};

/** One skill in a list: what it does, how it scored and what it costs. */
export function SkillCard({ s }: { s: SkillView }) {
  return (
    <Link href={`/skills/${s.slug}`} className="panel lift flex flex-col p-6">
      <span
        className={`self-start rounded-full px-2.5 py-1 text-[13px] leading-none ${BADGE[s.badge]}`}
      >
        {SKILL_BADGE_LABELS[s.badge]}
        {s.check ? ` ${String(s.check.passed)}/${String(s.check.total)}` : ''}
      </span>
      <h2 className="mt-4 text-[23px] leading-snug">{s.name}</h2>
      <p className="mt-2 text-[15px] leading-relaxed text-[var(--l-dim)]">{s.summary}</p>
      <p className="mt-auto flex items-baseline justify-between gap-3 pt-6 text-sm">
        <span className="truncate text-[var(--l-dim)]">
          by {s.seller}
          {s.usage30d.uses > 0 ? `, ${String(s.usage30d.uses)} uses` : ''}
        </span>
        <span className="shrink-0 font-mono">{priceText(s.priceUsd)}</span>
      </p>
    </Link>
  );
}
