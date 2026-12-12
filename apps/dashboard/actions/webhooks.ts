'use server';

import {
  BRAND,
  generateWebhookSecret,
  validateOutboundUrl,
  WEBHOOK_EVENT_TYPES,
} from '@aetherpay/core';
import { encryptSecret, enqueueEvent, loadEncryptionKey } from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { fail, str, type ActionState } from './state';

const allowPrivate = () =>
  process.env.WEBHOOK_ALLOW_PRIVATE_URLS === 'true' && process.env.NODE_ENV !== 'production';

export async function createWebhook(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const url = validateOutboundUrl(str(form, 'url'), allowPrivate()).toString();
    const events = form
      .getAll('events')
      .filter((e): e is string => typeof e === 'string')
      .filter((e) => (WEBHOOK_EVENT_TYPES as readonly string[]).includes(e));
    const count = await prisma.webhookEndpoint.count({ where: { projectId, format: 'json' } });
    if (count >= 20) return { error: 'A project can have at most 20 webhook endpoints' };
    const secret = generateWebhookSecret();
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        projectId,
        url,
        description: str(form, 'description').slice(0, 200) || null,
        events,
        secretEncrypted: encryptSecret(secret, loadEncryptionKey()),
      },
    });
    await audit(projectId, user.id, 'webhook.created', endpoint.id, { url, events });
    revalidatePath(`/projects/${projectId}/webhooks`);
    return {
      ok: 'Endpoint added. Copy the signing secret now: it will not be shown again.',
      secret,
    };
  } catch (err) {
    return fail(err);
  }
}

export async function sendTestEvent(projectId: string, endpointId: string): Promise<void> {
  await requireProject(projectId, 'ADMIN');
  const endpoint = await prisma.webhookEndpoint.findFirst({ where: { id: endpointId, projectId } });
  if (!endpoint) return;
  await enqueueEvent(
    prisma,
    projectId,
    'webhook.test',
    { message: `Hello from ${BRAND}` },
    new Date(),
    endpointId,
  );
  revalidatePath(`/projects/${projectId}/${endpoint.format === 'json' ? 'webhooks' : 'alerts'}`);
}

export async function setWebhookEnabled(
  projectId: string,
  endpointId: string,
  enabled: boolean,
): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.webhookEndpoint.update({ where: { id: endpointId, projectId }, data: { enabled } });
  await audit(projectId, user.id, enabled ? 'webhook.enabled' : 'webhook.disabled', endpointId);
  revalidatePath(`/projects/${projectId}/webhooks`);
}

export async function deleteWebhook(projectId: string, endpointId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.webhookEndpoint.delete({ where: { id: endpointId, projectId } });
  await audit(projectId, user.id, 'webhook.deleted', endpointId);
  revalidatePath(`/projects/${projectId}/webhooks`);
}

export async function retryDelivery(projectId: string, deliveryId: string): Promise<void> {
  await requireProject(projectId, 'ADMIN');
  await prisma.webhookDelivery.updateMany({
    where: { id: deliveryId, endpoint: { projectId }, status: 'FAILED' },
    data: { status: 'PENDING', nextAttemptAt: new Date(), attempts: 0 },
  });
  revalidatePath(`/projects/${projectId}/webhooks`);
}
