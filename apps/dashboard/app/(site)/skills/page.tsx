import { SKILL_BADGE_LABELS, SKILL_CATEGORIES, SKILL_CATEGORY_LABELS } from '@aetherpay/core';
import { listSkills } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';
import { prisma } from '@/lib/db';
import { SITE_URL } from '@/lib/skills';

export const metadata: Metadata = { title: 'Skills marketplace' };
export const dynamic = 'force-dynamic';

const BADGE_CLASS: Record<string, string> = {
  verified: 'border-emerald-400/40 text-emerald-300',
  tested: 'border-cyan-400/40 text-cyan-300',
  untested: 'border-[var(--l-line)] text-[var(--l-dim)]',
  failing: 'border-red-400/40 text-red-300',
};

export default async function Skills({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; category?: string }>;
}) {
  const { q, category } = await searchParams;
  const cat = (SKILL_CATEGORIES as readonly string[]).includes(category ?? '')
    ? category
    : undefined;
  const skills = await listSkills(prisma, {
    siteUrl: SITE_URL,
    limit: 120,
    ...(q ? { q } : {}),
    ...(cat ? { category: cat } : {}),
  });

  return (
    <PublicPage
      label="Skills marketplace"
      title="AI skills, tested before you pay"
      intro={
        <>
          Every skill is run by the platform against its test cases, including hidden ones the
          seller cannot tune for. Connect Claude once and use all of them, or try any skill here.
          Failed runs are free.{' '}
          <Link href="/go/connect" className="text-[var(--l-cyan)] hover:underline">
            Connect Claude →
          </Link>
        </>
      }
    >
      <form className="mb-4 flex flex-wrap gap-2" action="/skills">
        <input
          name="q"
          defaultValue={q ?? ''}
          placeholder="What should the skill do? e.g. extract invoices"
          className="min-w-0 flex-1 rounded-lg border border-[var(--l-line)] bg-transparent px-3 py-2 text-sm"
        />
        {cat ? <input type="hidden" name="category" value={cat} /> : null}
        <button
          type="submit"
          className="rounded-lg border border-[var(--l-line)] px-4 py-2 text-sm hover:border-[var(--l-cyan)]"
        >
          Search
        </button>
      </form>
      <nav className="mb-6 flex flex-wrap gap-2 text-xs">
        <Link
          href={q ? `/skills?q=${encodeURIComponent(q)}` : '/skills'}
          className={`rounded-full border px-3 py-1 ${cat ? 'border-[var(--l-line)] text-[var(--l-dim)]' : 'border-[var(--l-cyan)]'}`}
        >
          All
        </Link>
        {SKILL_CATEGORIES.map((c) => (
          <Link
            key={c}
            href={`/skills?category=${c}${q ? `&q=${encodeURIComponent(q)}` : ''}`}
            className={`rounded-full border px-3 py-1 ${cat === c ? 'border-[var(--l-cyan)]' : 'border-[var(--l-line)] text-[var(--l-dim)]'}`}
          >
            {SKILL_CATEGORY_LABELS[c]}
          </Link>
        ))}
      </nav>

      {skills.length === 0 ? (
        <p className="panel p-6 text-sm text-[var(--l-dim)]">
          {q || cat ? 'No skill matches yet.' : 'No skills listed yet.'}{' '}
          <Link href="/go/skills" className="text-[var(--l-cyan)] hover:underline">
            Sell the first one
          </Link>
          .
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {skills.map((s) => (
            <Link
              key={s.slug}
              href={`/skills/${s.slug}`}
              className="panel flex flex-col gap-2 p-5 transition-colors hover:border-[var(--l-cyan)]"
            >
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-medium">{s.name}</h2>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${BADGE_CLASS[s.badge] ?? ''}`}
                >
                  {SKILL_BADGE_LABELS[s.badge]}
                </span>
              </div>
              <p className="text-sm text-[var(--l-dim)]">{s.summary}</p>
              <div className="mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-2 font-mono text-xs text-[var(--l-dim)]">
                <span>{s.priceUsd === '0' ? 'Free' : `$${s.priceUsd} / use`}</span>
                {s.check ? (
                  <span>
                    tests {s.check.passed}/{s.check.total}
                  </span>
                ) : null}
                {s.usage30d.successPct !== null ? <span>{s.usage30d.successPct}% ok</span> : null}
                <span>{s.usage30d.uses} uses</span>
                <span>by {s.seller}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </PublicPage>
  );
}
