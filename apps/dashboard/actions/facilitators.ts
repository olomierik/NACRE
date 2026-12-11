'use server';

import { validateOutboundUrl } from '@aetherpay/core';
import { encryptSecret, loadEncryptionKey } from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { fail, str, type ActionState } from './state';

const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/;

export async function addFacilitator(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const slug = str(form, 'slug').toLowerCase();
    const name = str(form, 'name') || slug;
    const url = validateOutboundUrl(str(form, 'url'), false).toString().replace(/\/+$/, '');
    const feeFlatUsd = str(form, 'feeFlatUsd');
    const feeBps = str(form, 'feeBps');
    const priority = Number(str(form, 'priority') || '0');
    const authHeader = str(form, 'authHeader');
    if (!SLUG.test(slug)) return { error: 'Id: lowercase letters, numbers and dashes' };
    if (feeFlatUsd && !/^\d{1,6}(\.\d{1,6})?$/.test(feeFlatUsd))
      return { error: 'Flat fee must be a USD amount' };
    if (feeBps && !/^\d{1,4}$/.test(feeBps)) return { error: 'Fee in basis points must be 0-9999' };
    if (!Number.isInteger(priority) || priority < 0 || priority > 1000)
      return { error: 'Priority must be 0-1000' };
    const exists = await prisma.facilitator.findUnique({
      where: { projectId_slug: { projectId, slug } },
    });
    if (exists) return { error: 'A facilitator with this id already exists' };
    await prisma.facilitator.create({
      data: {
        projectId,
        slug,
        name,
        url,
        feeFlatUsd: feeFlatUsd || null,
        feeBps: feeBps ? Number(feeBps) : null,
        priority,
        authEncrypted: authHeader ? encryptSecret(authHeader, loadEncryptionKey()) : null,
      },
    });
    await audit(projectId, user.id, 'facilitator.added', slug, { url });
    revalidatePath(`/projects/${projectId}/facilitators`);
    return { ok: 'Facilitator added. The hosted router picks it up within a minute.' };
  } catch (err) {
    return fail(err);
  }
}

export async function setFacilitatorEnabled(
  projectId: string,
  id: string,
  enabled: boolean,
): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.facilitator.update({ where: { id, projectId }, data: { enabled } });
  await audit(projectId, user.id, enabled ? 'facilitator.enabled' : 'facilitator.disabled', id);
  revalidatePath(`/projects/${projectId}/facilitators`);
}

export async function removeFacilitator(projectId: string, id: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.facilitator.delete({ where: { id, projectId } });
  await audit(projectId, user.id, 'facilitator.removed', id);
  revalidatePath(`/projects/${projectId}/facilitators`);
}
