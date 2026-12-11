'use server';

import { generateApiKey } from '@aetherpay/core';
import { revalidatePath } from 'next/cache';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { fail, str, type ActionState } from './state';

/** Creates a key and returns it once. Only its SHA-256 hash is stored. */
export async function createApiKey(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const name = str(form, 'name') || 'Unnamed key';
    const kind = str(form, 'kind') === 'agent' ? 'agent' : 'server';
    const agentId = str(form, 'agentId');
    if (name.length > 80) return { error: 'Name is too long' };
    if (kind === 'agent') {
      const agent = await prisma.agent.findFirst({ where: { id: agentId, projectId } });
      if (!agent) return { error: 'Choose an agent for an agent key' };
    }
    const key = generateApiKey(kind);
    const row = await prisma.apiKey.create({
      data: {
        projectId,
        kind: kind === 'agent' ? 'AGENT' : 'SERVER',
        agentId: kind === 'agent' ? agentId : null,
        name,
        prefix: key.displayPrefix,
        hash: key.hash,
      },
    });
    await audit(projectId, user.id, 'api_key.created', row.id, { kind, name });
    revalidatePath(`/projects/${projectId}/keys`);
    if (kind === 'agent') revalidatePath(`/projects/${projectId}/agents/${agentId}`);
    return { ok: 'Key created. Copy it now: it will not be shown again.', secret: key.key };
  } catch (err) {
    return fail(err);
  }
}

export async function revokeApiKey(projectId: string, keyId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  const res = await prisma.apiKey.updateMany({
    where: { id: keyId, projectId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (res.count > 0) await audit(projectId, user.id, 'api_key.revoked', keyId);
  revalidatePath(`/projects/${projectId}`, 'layout');
}
