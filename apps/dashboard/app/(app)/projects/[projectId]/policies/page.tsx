import type { Metadata } from 'next';
import {
  compilePolicyAction,
  deletePolicy,
  savePolicy,
  setPolicyEnabled,
} from '@/actions/policies';
import { PolicyEditor } from '@/components/policy-editor';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  EmptyState,
  PageHeader,
} from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo } from '@/lib/format';
import { viewPolicy } from '@/lib/policies';

export const metadata: Metadata = { title: 'Policies' };

export default async function Policies({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ agent?: string }>;
}) {
  const { projectId } = await params;
  const { agent: agentParam } = await searchParams;
  const { role } = await requireProject(projectId);
  const [rows, agents] = await Promise.all([
    prisma.policy.findMany({
      where: { projectId },
      orderBy: [{ agentId: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.agent.findMany({
      where: { projectId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  const policies = rows.map(viewPolicy);
  const editable = canEdit(role);
  const defaultAgentId = agentParam && agentName.has(agentParam) ? agentParam : undefined;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Policies"
        description="Every payment must pass all enabled project policies (against project-wide spend) and the agent's own policies (against that agent's spend). The API enforces them before an agent signs."
      />

      {editable ? (
        <Card>
          <CardTitle>New policy</CardTitle>
          <CardDescription>
            Write it in English and review the compiled rules, or edit the JSON directly. Nothing is
            enforced until you save.
          </CardDescription>
          <div className="mt-4">
            <PolicyEditor
              compile={compilePolicyAction.bind(null, projectId)}
              save={savePolicy.bind(null, projectId)}
              agents={agents}
              defaultAgentId={defaultAgentId}
            />
          </div>
        </Card>
      ) : null}

      {policies.length === 0 ? (
        <EmptyState title="No policies yet">
          Without policies, only each agent&apos;s local per-request cap applies.
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {policies.map((p) => (
            <Card key={p.id} className={p.enabled ? undefined : 'opacity-70'}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium">
                    {p.name}{' '}
                    <Badge tone={p.agentId ? 'info' : 'neutral'}>
                      {p.agentId
                        ? `agent: ${agentName.get(p.agentId) ?? 'unknown'}`
                        : 'project-wide'}
                    </Badge>{' '}
                    {p.enabled ? null : <Badge>disabled</Badge>}
                    {p.rules ? null : <Badge tone="critical">invalid</Badge>}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {p.compiledBy === 'manual' ? 'Written by hand' : `Compiled by ${p.compiledBy}`}{' '}
                    · updated {timeAgo(p.updatedAt)}
                  </p>
                </div>
                {editable ? (
                  <div className="flex gap-2">
                    <form action={setPolicyEnabled.bind(null, projectId, p.id, !p.enabled)}>
                      <Button variant="outline" size="sm">
                        {p.enabled ? 'Disable' : 'Enable'}
                      </Button>
                    </form>
                    <form action={deletePolicy.bind(null, projectId, p.id)}>
                      <Button variant="ghost" size="sm">
                        Delete
                      </Button>
                    </form>
                  </div>
                ) : null}
              </div>
              <ul className="mt-3 list-disc pl-5 text-sm">
                {p.summary.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {p.sourceText ? (
                <blockquote className="mt-3 border-l-2 pl-3 text-sm text-muted-foreground">
                  “{p.sourceText}”
                </blockquote>
              ) : null}
              <details className="mt-3">
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  Rules JSON
                </summary>
                <pre className="mt-2 overflow-x-auto rounded bg-muted p-3 text-xs">{p.json}</pre>
              </details>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
