import {
  describeCheck,
  microsToDecimal,
  parseSkillChecks,
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
} from '@aetherpay/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  checkDraft,
  deleteTest,
  publish,
  rotateSecret,
  unlist,
  updateSkill,
  addTest,
} from '@/actions/skills';
import { ActionButton, SkillDraftForm, TestForm } from '@/components/skill-forms';
import { Badge, Button, Card, CardDescription, CardTitle, PageHeader } from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';

export const metadata: Metadata = { title: 'Skill' };

interface ResultRow {
  testId: string;
  name: string;
  hidden: boolean;
  passed: boolean;
  ms: number;
  error: string | null;
  output: string;
}

function results(raw: unknown): ResultRow[] {
  return Array.isArray(raw) ? (raw as ResultRow[]) : [];
}

export default async function SkillEditor({
  params,
}: {
  params: Promise<{ projectId: string; skillId: string }>;
}) {
  const { projectId, skillId } = await params;
  const { role } = await requireProject(projectId);
  const skill = await prisma.skill.findFirst({
    where: { id: skillId, projectId },
    include: {
      liveVersion: true,
      tests: { where: { source: 'SELLER' }, orderBy: { createdAt: 'asc' } },
      checkRuns: { orderBy: { startedAt: 'desc' }, take: 6 },
    },
  });
  if (!skill) notFound();
  const editable = canEdit(role);
  const categories = SKILL_CATEGORIES.map((id) => ({ id, label: SKILL_CATEGORY_LABELS[id] }));
  const lastDraft = skill.checkRuns.find((r) => r.versionId === null);
  const lastLive = skill.checkRuns.find((r) => r.versionId !== null);

  return (
    <div className="space-y-6">
      <PageHeader
        title={skill.name}
        description={skill.summary}
        actions={
          <div className="flex items-center gap-3 text-sm">
            {skill.suspendedReason ? (
              <Badge tone="critical">taken down</Badge>
            ) : skill.status === 'LIVE' ? (
              <Badge tone="good">live v{skill.liveVersion?.number ?? '?'}</Badge>
            ) : (
              <Badge>{skill.liveVersionId ? 'unlisted' : 'draft'}</Badge>
            )}
            {skill.status === 'LIVE' ? (
              <Link className="underline" href={`/skills/${skill.slug}`}>
                Public page
              </Link>
            ) : null}
          </div>
        }
      />

      {skill.suspendedReason ? (
        <Card className="border-critical/40">
          <CardTitle>Taken down by the platform</CardTitle>
          <CardDescription>{skill.suspendedReason}</CardDescription>
        </Card>
      ) : null}

      {editable ? (
        <Card>
          <CardTitle>Publish</CardTitle>
          <CardDescription>
            Publishing freezes the draft as a new version. Buyers see the platform’s check of the
            live version, including hidden tests.
          </CardDescription>
          <div className="mt-4 flex flex-wrap gap-4">
            <ActionButton
              action={checkDraft.bind(null, projectId, skillId)}
              label="Check the draft"
              busyLabel="Running the tests…"
              variant="outline"
            />
            <ActionButton
              action={publish.bind(null, projectId, skillId)}
              label={skill.liveVersionId ? 'Publish changes' : 'Publish'}
              busyLabel="Publishing…"
            />
            {skill.status === 'LIVE' ? (
              <form action={unlist.bind(null, projectId, skillId)}>
                <Button variant="outline">Unlist</Button>
              </form>
            ) : null}
            {skill.kind === 'ENDPOINT' ? (
              <ActionButton
                action={rotateSecret.bind(null, projectId, skillId)}
                label="New signing secret"
                busyLabel="Rotating…"
                variant="outline"
              />
            ) : null}
          </div>
        </Card>
      ) : null}

      {[
        { title: 'Last check of the draft', run: lastDraft },
        { title: 'Last platform check of the live version', run: lastLive },
      ].map(({ title, run }) =>
        run ? (
          <Card key={title}>
            <CardTitle>{title}</CardTitle>
            <CardDescription>
              {run.error
                ? run.error
                : `${String(run.passed)} of ${String(run.total)} passed · ${run.startedAt.toUTCString().slice(5, 22)}`}
            </CardDescription>
            <ul className="mt-3 space-y-2 text-sm">
              {results(run.results).map((r) => (
                <li key={r.testId}>
                  <span className={r.passed ? 'text-good' : 'text-critical'}>
                    {r.passed ? '✓' : '✗'}
                  </span>{' '}
                  {r.hidden && !skill.tests.some((t) => t.id === r.testId)
                    ? 'Platform test (hidden)'
                    : r.name}{' '}
                  <span className="text-xs text-muted-foreground">{r.ms} ms</span>
                  {r.error ? <p className="text-xs text-critical">{r.error}</p> : null}
                  {skill.tests.some((t) => t.id === r.testId) && r.output ? (
                    <pre className="mt-1 max-h-32 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
                      {r.output}
                    </pre>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
        ) : null,
      )}

      <Card>
        <CardTitle>Test cases ({skill.tests.length})</CardTitle>
        <CardDescription>
          At least one before publishing; three or more passing tests (and a recent check) earn the
          Verified badge. Hidden tests are graded but never shown to buyers.
        </CardDescription>
        <ul className="mt-4 space-y-3">
          {skill.tests.map((t) => (
            <li key={t.id} className="rounded-md border p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">
                  {t.name} {t.hidden ? <Badge>hidden</Badge> : null}
                </p>
                {editable ? (
                  <form action={deleteTest.bind(null, projectId, skillId, t.id)}>
                    <Button size="sm" variant="ghost">
                      Remove
                    </Button>
                  </form>
                ) : null}
              </div>
              <p className="mt-1 line-clamp-2 font-mono text-xs text-muted-foreground">{t.input}</p>
              <ul className="mt-1 text-xs text-muted-foreground">
                {parseSkillChecks(t.checks).map((c, i) => (
                  <li key={i}>· {describeCheck(c)}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {editable ? (
          <div className="mt-6 border-t pt-4">
            <TestForm action={addTest.bind(null, projectId, skillId)} />
          </div>
        ) : null}
      </Card>

      {editable ? (
        <Card>
          <CardTitle>Draft</CardTitle>
          <CardDescription>
            Address <span className="font-mono">{skill.slug}</span>. Price $
            {microsToDecimal(skill.priceMicros)}.
          </CardDescription>
          <div className="mt-4">
            <SkillDraftForm
              action={updateSkill.bind(null, projectId, skillId)}
              categories={categories}
              isNew={false}
              initial={{
                name: skill.name,
                summary: skill.summary,
                description: skill.description,
                category: skill.category,
                kind: skill.kind,
                instructions: skill.instructions,
                endpointUrl: skill.endpointUrl ?? '',
                inputHint: skill.inputHint,
                priceUsd: microsToDecimal(skill.priceMicros),
                freeTrialRuns: skill.freeTrialRuns,
              }}
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
