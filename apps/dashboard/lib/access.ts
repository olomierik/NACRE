import 'server-only';
import type { MemberRole, Prisma } from '@aetherpay/db';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';

const RANK: Record<MemberRole, number> = { VIEWER: 1, ADMIN: 2, OWNER: 3 };

/** The session, read once per request (the sidebar, layout and page all ask for it). */
export const currentSession = cache(() => auth());

/** One lookup per request: the project layout and the page inside it both check access. */
const membership = cache((projectId: string, userId: string) =>
  prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    include: { project: true },
  }),
);

export async function requireUser(): Promise<{
  id: string;
  email: string | null;
  name: string | null;
}> {
  const session = await currentSession();
  const id = session?.user.id;
  if (!id) redirect('/signin');
  return { id, email: session.user.email ?? null, name: session.user.name ?? null };
}

/**
 * Every project page and server action goes through this: the signed-in user must be a
 * member with at least `min` role. Non-members get a 404 (no project enumeration).
 */
export async function requireProject(projectId: string, min: MemberRole = 'VIEWER') {
  const user = await requireUser();
  const member = await membership(projectId, user.id);
  if (!member) notFound();
  if (RANK[member.role] < RANK[min]) {
    throw new Error(`This action needs the ${min.toLowerCase()} role`);
  }
  return { user, project: member.project, role: member.role };
}

export function canEdit(role: MemberRole): boolean {
  return RANK[role] >= RANK.ADMIN;
}

export async function audit(
  projectId: string,
  actor: string,
  action: string,
  target?: string,
  data?: Record<string, unknown>,
): Promise<void> {
  await prisma.auditEvent.create({
    data: {
      projectId,
      actor,
      action,
      target: target ?? null,
      ...(data ? { data: data as Prisma.InputJsonValue } : {}),
    },
  });
}
