'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { audit, requireProject, requireUser } from '@/lib/access';
import { prisma } from '@/lib/db';
import { fail, str, type ActionState } from './state';

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export async function createProject(_prev: ActionState, form: FormData): Promise<ActionState> {
  let projectId: string;
  try {
    const user = await requireUser();
    const name = str(form, 'name');
    if (name.length < 2 || name.length > 80) return { error: 'Name must be 2-80 characters' };
    const project = await prisma.project.create({
      data: { name, members: { create: { userId: user.id, role: 'OWNER' } } },
    });
    await audit(project.id, user.id, 'project.created', project.id);
    projectId = project.id;
  } catch (err) {
    return fail(err);
  }
  redirect(`/projects/${projectId}`);
}

const SVM_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const STRATEGIES = ['balanced', 'cheapest', 'fastest', 'reliable', 'priority'];

export async function updateProject(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const name = str(form, 'name');
    const payToEvm = str(form, 'payToEvm');
    const payToSvm = str(form, 'payToSvm');
    const routingStrategy = str(form, 'routingStrategy') || 'balanced';
    if (name.length < 2 || name.length > 80) return { error: 'Name must be 2-80 characters' };
    if (payToEvm && !EVM_ADDRESS.test(payToEvm))
      return { error: 'EVM payout address is not valid' };
    if (payToSvm && !SVM_ADDRESS.test(payToSvm))
      return { error: 'Solana payout address is not valid' };
    if (!STRATEGIES.includes(routingStrategy)) return { error: 'Unknown routing strategy' };
    await prisma.project.update({
      where: { id: projectId },
      data: { name, payToEvm: payToEvm || null, payToSvm: payToSvm || null, routingStrategy },
    });
    await audit(projectId, user.id, 'project.updated', projectId, { routingStrategy });
    revalidatePath(`/projects/${projectId}`, 'layout');
    return { ok: 'Saved' };
  } catch (err) {
    return fail(err);
  }
}
