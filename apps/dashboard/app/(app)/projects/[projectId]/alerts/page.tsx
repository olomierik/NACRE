import { DEFAULT_ALERT_EVENTS } from '@aetherpay/core';
import type { Metadata } from 'next';
import { createAlert, deleteAlert } from '@/actions/desk';
import { sendTestEvent } from '@/actions/webhooks';
import { AlertForm } from '@/components/desk-forms';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui';
import { canEdit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { timeAgo } from '@/lib/format';
import { projectPlan } from '@/lib/plan';

export const metadata: Metadata = { title: 'Alerts' };

const NAME = { slack: 'Slack', discord: 'Discord', telegram: 'Telegram' } as Record<string, string>;
const TONE = { PENDING: 'info', SUCCEEDED: 'good', FAILED: 'critical' } as const;

export default async function Alerts({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const [channels, plan] = await Promise.all([
    prisma.webhookEndpoint.findMany({
      where: { projectId, format: { not: 'json' } },
      orderBy: { createdAt: 'asc' },
      include: { deliveries: { orderBy: { createdAt: 'desc' }, take: 1 } },
    }),
    projectPlan(projectId),
  ]);
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Alerts"
        description="Get a message on your phone when something needs you: a payment waiting for approval, a blocked payment, a guarantee that broke its promise or fell below its bond floor, or a dispute."
      />
      {editable ? (
        <Card>
          <CardTitle>Add a channel</CardTitle>
          <CardDescription>
            {plan.limits.alertChannels === 1
              ? 'The Free plan includes one channel; Pro allows 20.'
              : `Your plan allows ${String(plan.limits.alertChannels)} channels.`}{' '}
            Sends: {DEFAULT_ALERT_EVENTS.join(', ')}.
          </CardDescription>
          <div className="mt-4">
            <AlertForm action={createAlert.bind(null, projectId)} />
          </div>
        </Card>
      ) : null}

      {channels.length === 0 ? (
        <EmptyState title="No alert channels yet">
          Approvals wait up to an hour and disputes must be raised within 24 hours of a result, so
          an alert is the quickest way to not miss them.
        </EmptyState>
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>Channel</Th>
                <Th>Last alert</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => {
                const last = c.deliveries[0];
                return (
                  <tr key={c.id}>
                    <Td>
                      <span className="font-medium">{NAME[c.format] ?? c.format}</span>
                      <span className="block text-xs text-muted-foreground">{c.url}</span>
                    </Td>
                    <Td>
                      {last ? (
                        <>
                          <Badge tone={TONE[last.status]}>{last.status.toLowerCase()}</Badge>
                          <span className="ml-2 text-xs text-muted-foreground">
                            {last.eventType} · {timeAgo(last.createdAt)}
                          </span>
                          {last.lastError ? (
                            <span className="block text-xs text-muted-foreground">
                              {last.lastError}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">none yet</span>
                      )}
                    </Td>
                    <Td>
                      {editable ? (
                        <div className="flex justify-end gap-1">
                          <form action={sendTestEvent.bind(null, projectId, c.id)}>
                            <Button variant="outline" size="sm">
                              Send test
                            </Button>
                          </form>
                          <form action={deleteAlert.bind(null, projectId, c.id)}>
                            <Button variant="ghost" size="sm">
                              Delete
                            </Button>
                          </form>
                        </div>
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
