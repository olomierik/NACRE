'use server';

import { enqueueEvent } from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { overLimit, projectPlan } from '@/lib/plan';
import { fail, str, type ActionState } from './state';

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{1,62}$/;

export async function createAgent(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  let agentId: string;
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const name = str(form, 'name');
    const description = str(form, 'description');
    const walletAddress = str(form, 'walletAddress');
    const dailyBudget = str(form, 'dailyBudget');
    if (!NAME.test(name)) return { error: 'Name: 2-63 letters, numbers, spaces, . _ or -' };
    if (dailyBudget && !/^\d{1,9}(\.\d{1,6})?$/.test(dailyBudget)) {
      return { error: 'Daily budget must be a USD amount like 5 or 0.50' };
    }
    const exists = await prisma.agent.findUnique({
      where: { projectId_name: { projectId, name } },
    });
    if (exists) return { error: 'An agent with this name already exists' };
    const limit = overLimit(
      await projectPlan(projectId),
      'agents',
      await prisma.agent.count({ where: { projectId } }),
    );
    if (limit) return { error: limit };
    const agent = await prisma.agent.create({
      data: {
        projectId,
        name,
        description: description || null,
        walletAddress: walletAddress || null,
        ...(dailyBudget
          ? {
              policies: {
                create: {
                  projectId,
                  name: 'Budget',
                  rules: { version: 1, limits: { daily: dailyBudget }, allow: {}, deny: {} },
                  compiledBy: 'manual',
                },
              },
            }
          : {}),
      },
    });
    await audit(projectId, user.id, 'agent.created', agent.id, { name });
    agentId = agent.id;
  } catch (err) {
    return fail(err);
  }
  redirect(`/projects/${projectId}/agents/${agentId}`);
}

export async function setAgentPaused(
  projectId: string,
  agentId: string,
  paused: boolean,
  form?: FormData,
): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  const reason = form ? str(form, 'reason').slice(0, 200) : '';
  await prisma.$transaction(async (tx) => {
    const agent = await tx.agent.update({
      where: { id: agentId, projectId },
      data: paused
        ? { status: 'PAUSED', pausedAt: new Date(), pausedReason: reason || null }
        : { status: 'ACTIVE', pausedAt: null, pausedReason: null },
    });
    await enqueueEvent(tx, projectId, paused ? 'agent.paused' : 'agent.resumed', {
      agentId,
      agentName: agent.name,
      reason: reason || null,
      by: user.email ?? user.name ?? user.id,
    });
  });
  await audit(projectId, user.id, paused ? 'agent.paused' : 'agent.resumed', agentId, { reason });
  revalidatePath(`/projects/${projectId}`, 'layout');
}

export async function deleteAgent(projectId: string, agentId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.agent.delete({ where: { id: agentId, projectId } });
  await audit(projectId, user.id, 'agent.deleted', agentId);
  revalidatePath(`/projects/${projectId}/agents`);
  redirect(`/projects/${projectId}/agents`);
}
