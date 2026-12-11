import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { DESK } from '@/components/app-sidebar';
import { prisma } from '@/lib/db';

/** Sidebar links outside a project: open the section in the user's first project. */
export default async function Go({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  const key = section === 'overview' ? '' : section;
  if (!DESK.some((d) => d.key === key)) redirect('/projects');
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
