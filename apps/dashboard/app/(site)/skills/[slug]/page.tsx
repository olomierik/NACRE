import { describeCheck, SKILL_BADGE_LABELS, SKILL_CATEGORY_LABELS } from '@aetherpay/core';
import type { SkillCategory } from '@aetherpay/core';
import { getSkillDetail } from '@aetherpay/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { trySkill } from '@/actions/skills';
import { PublicPage, Stat } from '@/components/public-page';
import { TryForm } from '@/components/skill-forms';
import { currentSession } from '@/lib/access';
import { prisma } from '@/lib/db';
import { editableProjects, SITE_URL } from '@/lib/skills';

export const dynamic = 'force-dynamic';

const SLUG = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  if (!SLUG.test(slug)) return { title: 'Skill' };
  const s = await getSkillDetail(prisma, slug, { siteUrl: SITE_URL });
  return s ? { title: s.name, description: s.summary } : { title: 'Skill' };
}

export default async function SkillPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG.test(slug)) notFound();
  const s = await getSkillDetail(prisma, slug, { siteUrl: SITE_URL });
  if (!s) notFound();
  const session = await currentSession();
  const projects = session?.user.id ? await editableProjects(session.user.id) : [];
  const checkPct =
    s.check && s.check.total ? Math.round((s.check.passed / s.check.total) * 100) : null;

  return (
    <PublicPage
      label={`${SKILL_CATEGORY_LABELS[s.category as SkillCategory]} skill · by ${s.seller}`}
      title={s.name}
      intro={s.summary}
      width="max-w-5xl"
    >
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat
          label="Status"
          value={SKILL_BADGE_LABELS[s.badge]}
          hint="From the platform's own test runs"
        />
        <Stat
          label="Tests passed"
          value={s.check ? `${String(s.check.passed)}/${String(s.check.total)}` : '–'}
          hint={
            s.check
              ? `${String(checkPct)}% · ${String(s.check.hiddenPassed)}/${String(s.check.hiddenTotal)} hidden · ${s.check.at.slice(0, 10)}`
              : 'Not checked yet'
          }
        />
        <Stat
          label="Real use, 30 days"
          value={s.usage30d.successPct === null ? '–' : `${String(s.usage30d.successPct)}%`}
          hint={`${String(s.usage30d.runs)} runs${s.usage30d.avgMs ? ` · avg ${String(Math.round(s.usage30d.avgMs))} ms` : ''}`}
        />
        <Stat
          label="Price"
          value={s.priceUsd === '0' ? 'Free' : `$${s.priceUsd}`}
          hint={
            s.priceUsd === '0'
              ? 'per use'
              : `per use · ${String(s.freeTrialRuns)} free ${s.freeTrialRuns === 1 ? 'try' : 'tries'}, failed runs free`
          }
        />
      </div>

      <section className="mt-8 grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-6">
          <div className="panel p-5">
            <p className="hud-label">Try it</p>
            <p className="mt-1 text-sm text-[var(--l-dim)]">Input: {s.inputHint}</p>
            <div className="mt-3">
              {projects.length ? (
                <TryForm
                  action={trySkill.bind(null, s.slug)}
                  projects={projects}
                  inputHint={s.inputHint}
                  example={s.tests[0]?.input ?? ''}
                />
              ) : (
                <Link
                  href={`/signin?next=${encodeURIComponent(`/skills/${s.slug}`)}`}
                  className="inline-block rounded-lg border border-[var(--l-line)] px-4 py-2 text-sm hover:border-[var(--l-cyan)]"
                >
                  {session?.user.id
                    ? 'Create a project to try it'
                    : 'Connect your wallet to try it'}
                </Link>
              )}
            </div>
          </div>

          <div className="panel p-5">
            <p className="hud-label">Use it from Claude</p>
            <p className="mt-2 text-sm text-[var(--l-dim)]">
              Connect Claude once and ask for it by name: “use the{' '}
              <span className="font-mono text-[var(--l-text)]">{s.slug}</span> skill on …”. Claude
              finds, tries and pays for skills within the limits you set.{' '}
              <Link href="/go/connect" className="text-[var(--l-cyan)] hover:underline">
                Connect Claude →
              </Link>
            </p>
          </div>

          {s.description ? (
            <div className="panel p-5">
              <p className="hud-label">About</p>
              <p className="mt-2 text-sm whitespace-pre-wrap text-[var(--l-dim)]">
                {s.description}
              </p>
            </div>
          ) : null}
          {s.usageNotes ? (
            <div className="panel p-5">
              <p className="hud-label">Usage notes</p>
              <p className="mt-2 text-sm whitespace-pre-wrap text-[var(--l-dim)]">{s.usageNotes}</p>
            </div>
          ) : null}
        </div>

        <div className="space-y-6">
          <div className="panel p-5">
            <p className="hud-label">Test cases</p>
            {s.tests.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--l-dim)]">All tests are hidden.</p>
            ) : (
              <ul className="mt-2 space-y-3 text-sm">
                {s.tests.map((t) => (
                  <li key={t.name}>
                    <p className="font-medium">{t.name}</p>
                    <p className="mt-1 line-clamp-3 font-mono text-xs text-[var(--l-dim)]">
                      {t.input}
                    </p>
                    <ul className="mt-1 text-xs text-[var(--l-dim)]">
                      {t.checks.map((c, i) => (
                        <li key={i}>· {describeCheck(c)}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            {s.hiddenTests ? (
              <p className="mt-3 text-xs text-[var(--l-dim)]">
                Plus {s.hiddenTests} hidden {s.hiddenTests === 1 ? 'test' : 'tests'}, graded but not
                shown, so a skill cannot be tuned to pass only the visible ones.
              </p>
            ) : null}
          </div>
          <div className="panel p-5 text-sm">
            <p className="hud-label">What using it involves</p>
            <ul className="mt-2 space-y-1 text-[var(--l-dim)]">
              {s.access.map((a) => (
                <li key={a}>· {a}</li>
              ))}
            </ul>
          </div>
          <div className="panel p-5 text-xs text-[var(--l-dim)]">
            <p className="hud-label">Versions</p>
            <ul className="mt-2 space-y-1 font-mono">
              {s.versions.map((v) => (
                <li key={v.number}>
                  v{v.number} · {v.createdAt.slice(0, 10)} · {v.fingerprint.slice(0, 12)}
                </li>
              ))}
            </ul>
            <p className="mt-2">
              The fingerprint changes whenever the content does, so an update can never slip in
              under a version you already tried.
            </p>
          </div>
        </div>
      </section>
    </PublicPage>
  );
}
