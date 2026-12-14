import { SKILL_CATEGORIES, SKILL_CATEGORY_LABELS } from '@aetherpay/core';
import { listSkills } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';
import { SkillCard } from '@/components/site/skill-card';
import { prisma } from '@/lib/db';
import { SITE_URL } from '@/lib/skills';

export const metadata: Metadata = { title: 'Skills marketplace' };
export const dynamic = 'force-dynamic';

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
      label="Marketplace"
      title="AI skills, tested before you pay"
      intro={
        <>
          We run every skill against its tests, including hidden ones the seller cannot tune for.
          Connect Claude once and use all of them, or try any skill here. Failed runs are free.{' '}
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
          className="field min-w-0 flex-1"
        />
        {cat ? <input type="hidden" name="category" value={cat} /> : null}
        <button type="submit" className="btn btn-line">
          Search
        </button>
      </form>
      <nav className="mb-8 flex flex-wrap gap-2 text-sm">
        <Link
          href={q ? `/skills?q=${encodeURIComponent(q)}` : '/skills'}
          className={`rounded-full border px-3.5 py-1.5 ${cat ? 'border-[var(--l-line)] text-[var(--l-dim)]' : 'border-[var(--l-cyan)]'}`}
        >
          All
        </Link>
        {SKILL_CATEGORIES.map((c) => (
          <Link
            key={c}
            href={`/skills?category=${c}${q ? `&q=${encodeURIComponent(q)}` : ''}`}
            className={`rounded-full border px-3.5 py-1.5 ${cat === c ? 'border-[var(--l-cyan)]' : 'border-[var(--l-line)] text-[var(--l-dim)]'}`}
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
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {skills.map((s) => (
            <SkillCard key={s.slug} s={s} />
          ))}
        </div>
      )}
    </PublicPage>
  );
}
