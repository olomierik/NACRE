/**
 * Live payment feed (Server-Sent Events). Polls Postgres for rows changed since the last
 * tick (new payments and status changes) and pushes them as `payment` events. Polling a
 * covered index keeps this stateless, so it works on any number of dashboard instances.
 */
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { filterWhere, parseFilter, toFeed } from '@/lib/payments';
import { PAYMENT_SELECT } from '@/lib/queries';

export const dynamic = 'force-dynamic';

const POLL_MS = 2000;
const MAX_LIFETIME_MS = 10 * 60_000; // clients reconnect automatically

export async function GET(
  req: Request,
  ctx: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await ctx.params;
  const session = await auth();
  const userId = session?.user.id;
  if (!userId) return new Response('Unauthorized', { status: 401 });
  const member = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });
  if (!member) return new Response('Not found', { status: 404 });

  const url = new URL(req.url);
  const filter = parseFilter(Object.fromEntries(url.searchParams));
  const where = filterWhere(projectId, filter);
  const encoder = new TextEncoder();
  let cursor = new Date();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const started = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        controller.close();
      };
      req.signal.addEventListener('abort', close);
      send('retry: 3000\n\n');

      const tick = async () => {
        if (closed) return;
        if (Date.now() - started > MAX_LIFETIME_MS) {
          close();
          return;
        }
        try {
          // Small overlap so a row committed during the previous query is not missed;
          // the client de-duplicates by id.
          const since = new Date(cursor.getTime() - 1000);
          const rows = await prisma.payment.findMany({
            where: { ...where, updatedAt: { gt: since } },
            select: { ...PAYMENT_SELECT, updatedAt: true },
            orderBy: { updatedAt: 'asc' },
            take: 200,
          });
          for (const r of rows) {
            if (r.updatedAt > cursor) cursor = r.updatedAt;
            send(`event: payment\ndata: ${JSON.stringify(toFeed(r))}\n\n`);
          }
          if (rows.length === 0) send(': keepalive\n\n');
        } catch {
          send('event: error\ndata: {"message":"feed query failed"}\n\n');
        }
        timer = setTimeout(() => void tick(), POLL_MS);
      };
      void tick();
    },
    cancel() {
      closed = true;
      clearTimeout(timer);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
