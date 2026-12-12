import { WEBHOOK_EVENT_TYPES } from '@aetherpay/core';
import type { Metadata } from 'next';
import {
  deleteWebhook,
  retryDelivery,
  sendTestEvent,
  setWebhookEnabled,
  createWebhook,
} from '@/actions/webhooks';
import { WebhookForm } from '@/components/forms';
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

export const metadata: Metadata = { title: 'Webhooks' };

const TONE = { PENDING: 'info', SUCCEEDED: 'good', FAILED: 'critical' } as const;

export default async function Webhooks({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { role } = await requireProject(projectId);
  const [endpoints, deliveries] = await Promise.all([
    prisma.webhookEndpoint.findMany({
      where: { projectId, format: 'json' },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.webhookDelivery.findMany({
      where: { endpoint: { projectId, format: 'json' } },
      include: { endpoint: { select: { url: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
  ]);
  const editable = canEdit(role);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Webhooks"
        description="Signed POST requests for payment and agent events, retried with backoff for up to 3 days."
      />
      {editable ? (
        <Card>
          <CardTitle>Add an endpoint</CardTitle>
          <CardDescription>
            Verify each request with the AetherPay-Signature header and your signing secret (see the
            docs). Only public HTTPS URLs are accepted.
          </CardDescription>
          <div className="mt-4">
            <WebhookForm
              action={createWebhook.bind(null, projectId)}
              eventTypes={WEBHOOK_EVENT_TYPES}
            />
          </div>
        </Card>
      ) : null}

      {endpoints.length === 0 ? (
        <EmptyState title="No endpoints yet" />
      ) : (
        <Card className="p-0">
          <Table>
            <thead>
              <tr>
                <Th>URL</Th>
                <Th>Events</Th>
                <Th>Status</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {endpoints.map((e) => (
                <tr key={e.id}>
                  <Td className="max-w-80">
                    <span className="block truncate font-mono text-xs" title={e.url}>
                      {e.url}
                    </span>
                    {e.description ? (
                      <span className="text-xs text-muted-foreground">{e.description}</span>
                    ) : null}
                  </Td>
                  <Td className="text-xs text-muted-foreground">
                    {e.events.length ? e.events.join(', ') : 'all events'}
                  </Td>
                  <Td>
                    <Badge tone={e.enabled ? 'good' : 'neutral'}>
                      {e.enabled ? 'enabled' : 'disabled'}
                    </Badge>
                  </Td>
                  <Td>
                    {editable ? (
                      <div className="flex justify-end gap-1">
                        <form action={sendTestEvent.bind(null, projectId, e.id)}>
                          <Button variant="outline" size="sm" disabled={!e.enabled}>
                            Send test
                          </Button>
                        </form>
                        <form action={setWebhookEnabled.bind(null, projectId, e.id, !e.enabled)}>
                          <Button variant="ghost" size="sm">
                            {e.enabled ? 'Disable' : 'Enable'}
                          </Button>
                        </form>
                        <form action={deleteWebhook.bind(null, projectId, e.id)}>
                          <Button variant="ghost" size="sm">
                            Delete
                          </Button>
                        </form>
                      </div>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      <Card className="p-0">
        <div className="p-5 pb-2">
          <CardTitle>Recent deliveries</CardTitle>
        </div>
        {deliveries.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">No deliveries yet.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Event</Th>
                <Th>Endpoint</Th>
                <Th>Status</Th>
                <Th>Attempts</Th>
                <Th>Last response</Th>
                <Th>Created</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.id}>
                  <Td className="font-mono text-xs">{d.eventType}</Td>
                  <Td className="max-w-56">
                    <span className="block truncate text-xs" title={d.endpoint.url}>
                      {d.endpoint.url.replace(/^https?:\/\//, '')}
                    </span>
                  </Td>
                  <Td>
                    <Badge tone={TONE[d.status]}>{d.status.toLowerCase()}</Badge>
                    {d.status === 'PENDING' && d.attempts > 0 ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        next try {timeAgo(d.nextAttemptAt).replace(' ago', '')}
                      </p>
                    ) : null}
                  </Td>
                  <Td>{d.attempts}</Td>
                  <Td className="max-w-56 text-xs text-muted-foreground">
                    {d.lastStatus ? `HTTP ${String(d.lastStatus)}` : null} {d.lastError ?? null}
                  </Td>
                  <Td className="text-muted-foreground">{timeAgo(d.createdAt)}</Td>
                  <Td>
                    {editable && d.status === 'FAILED' ? (
                      <form action={retryDelivery.bind(null, projectId, d.id)}>
                        <Button variant="outline" size="sm">
                          Retry
                        </Button>
                      </form>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
