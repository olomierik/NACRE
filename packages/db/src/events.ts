/**
 * Webhook outbox: events are written as WebhookDelivery rows, ideally in the same
 * transaction as the change that caused them. The API's worker sends them.
 */
import { randomUUID } from 'node:crypto';
import type { WebhookEvent, WebhookEventType } from '@aetherpay/core';
import type { Prisma, PrismaClient } from './generated/prisma/client.js';

type Tx = Prisma.TransactionClient | PrismaClient;

export async function enqueueEvent(
  db: Tx,
  projectId: string,
  type: WebhookEventType,
  data: Record<string, unknown>,
  now = new Date(),
  /** Only this endpoint (used by "Send test"). */
  endpointId?: string,
): Promise<number> {
  const endpoints = await db.webhookEndpoint.findMany({
    where: { projectId, enabled: true, ...(endpointId ? { id: endpointId } : {}) },
    select: { id: true, events: true },
  });
  const targets = endpoints.filter(
    (e) => type === 'webhook.test' || e.events.length === 0 || e.events.includes(type),
  );
  if (targets.length === 0) return 0;
  const event: WebhookEvent = {
    id: `evt_${randomUUID().replace(/-/g, '')}`,
    type,
    createdAt: now.toISOString(),
    projectId,
    data,
  };
  await db.webhookDelivery.createMany({
    data: targets.map((t) => ({
      endpointId: t.id,
      eventId: event.id,
      eventType: type,
      payload: event as unknown as Prisma.InputJsonValue,
      nextAttemptAt: now,
    })),
    skipDuplicates: true,
  });
  return targets.length;
}
