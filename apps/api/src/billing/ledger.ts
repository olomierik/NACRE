import { Prisma, type LedgerType } from '../generated/prisma/client.js';
import type { Db } from '../lib/db.js';

type LedgerClient = Pick<Db, 'ledgerEntry'>;

export interface LedgerInput {
  idempotencyKey: string;
  /** Exactly one of accountId (developer money) and minerId (miner earnings) is set. */
  accountId?: string;
  minerId?: string;
  type: LedgerType;
  /** Signed integer micro-dollars: credits positive, debits negative. */
  amountMicros: bigint;
  refId?: string;
  description?: string;
}

/**
 * Append one ledger row. Idempotent: a second call with the same key returns the existing
 * row and `created: false` instead of writing twice (CLAUDE.md rule 5).
 */
export async function appendLedger(db: LedgerClient, input: LedgerInput) {
  if ((input.accountId === undefined) === (input.minerId === undefined)) {
    throw new Error('A ledger entry belongs to exactly one account or miner');
  }
  // Check first: inside a transaction a unique violation would abort the whole transaction.
  const existing = await db.ledgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return { created: false, entry: existing };
  try {
    const entry = await db.ledgerEntry.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        accountId: input.accountId ?? null,
        minerId: input.minerId ?? null,
        type: input.type,
        amountMicros: input.amountMicros,
        refId: input.refId ?? null,
        description: input.description ?? null,
      },
    });
    return { created: true, entry };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const entry = await db.ledgerEntry.findUniqueOrThrow({
        where: { idempotencyKey: input.idempotencyKey },
      });
      return { created: false, entry };
    }
    throw e;
  }
}

/** Account balance = sum of its ledger entries (micro-dollars). */
export async function ledgerBalance(db: LedgerClient, accountId: string): Promise<bigint> {
  const r = await db.ledgerEntry.aggregate({ where: { accountId }, _sum: { amountMicros: true } });
  return r._sum.amountMicros ?? 0n;
}
