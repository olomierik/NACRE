import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export type Db = PrismaClient;

export interface DbTimeouts {
  /** How long to wait for a new database connection. */
  connectTimeoutMs?: number;
  /** How long a transaction may wait to start (Prisma `maxWait`, its default 2000). */
  txMaxWaitMs?: number;
  /** How long an interactive transaction may run (Prisma `timeout`, its default 5000). */
  txTimeoutMs?: number;
}

export function createDb(databaseUrl: string, timeouts: DbTimeouts = {}): Db {
  // node-postgres uses unnamed statements, which is compatible with Supabase's
  // transaction pooler. https://supabase.com/docs/guides/database/prisma
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    connectionTimeoutMillis: timeouts.connectTimeoutMs ?? 5_000,
  });
  return new PrismaClient({
    adapter,
    transactionOptions: {
      maxWait: timeouts.txMaxWaitMs ?? 2_000,
      timeout: timeouts.txTimeoutMs ?? 5_000,
    },
  });
}
