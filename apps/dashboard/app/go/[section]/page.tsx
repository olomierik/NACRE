import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { isDeskKey } from '@/lib/desk';

/** Sidebar links outside a project: open the section in the user's first project. */
export default async function Go({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  const key = section === 'overview' ? '' : section;
  if (!isDeskKey(key)) redirect('/projects');
  const session = await auth();
  if (!session?.user.id) redirect(`/signin?next=${encodeURIComponent(`/go/${section}`)}`);
  const first = await prisma.projectMember.findFirst({
    where: { userId: session.user.id },
    orderBy: { createdAt: 'asc' },
    select: { projectId: true },
  });
  if (!first) redirect('/projects');
  redirect(`/projects/${first.projectId}${key ? `/${key}` : ''}`);
}
