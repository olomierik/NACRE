import 'server-only';
import type { Prisma } from '@aetherpay/db';
import type { PAYMENT_SELECT } from '@/lib/queries';

type Row = Prisma.PaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

/** JSON-safe payment row, shared by the server-rendered table and the live feed. */
export interface FeedPayment {
  id: string;
  direction: 'OUTBOUND' | 'INBOUND';
  status: string;
  url: string;
  host: string;
  network: string;
  amountMicros: string | null;
  payTo: string;
  payer: string | null;
  transaction: string | null;
  denyCode: string | null;
  errorReason: string | null;
  facilitatorId: string | null;
  createdAt: string;
  agent: { id: string; name: string } | null;
}

export function toFeed(p: Row): FeedPayment {
  return {
    id: p.id,
    direction: p.direction,
    status: p.status,
    url: p.url,
    host: p.host,
    network: p.network,
    amountMicros: p.amountMicros?.toString() ?? null,
    payTo: p.payTo,
    payer: p.payer,
    transaction: p.transaction,
    denyCode: p.denyCode,
    errorReason: p.errorReason,
    facilitatorId: p.facilitatorId,
    createdAt: p.createdAt.toISOString(),
    agent: p.agent,
  };
}

export interface FeedFilter {
  direction?: 'OUTBOUND' | 'INBOUND' | undefined;
  status?: string | undefined;
  agentId?: string | undefined;
}

const STATUSES = ['AUTHORIZED', 'DENIED', 'VERIFIED', 'SETTLED', 'FAILED', 'CANCELED'] as const;

export function parseFilter(sp: Record<string, string | string[] | undefined>): FeedFilter {
  const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
  const direction = one('direction');
  const status = one('status');
  const agentId = one('agent');
  return {
    ...(direction === 'OUTBOUND' || direction === 'INBOUND' ? { direction } : {}),
    ...(status && (STATUSES as readonly string[]).includes(status) ? { status } : {}),
    ...(agentId && /^[a-z0-9]{10,40}$/i.test(agentId) ? { agentId } : {}),
  };
}

export function filterWhere(projectId: string, f: FeedFilter): Prisma.PaymentWhereInput {
  return {
    projectId,
    ...(f.direction ? { direction: f.direction } : {}),
    ...(f.status ? { status: f.status as (typeof STATUSES)[number] } : {}),
    ...(f.agentId ? { agentId: f.agentId } : {}),
  };
}
