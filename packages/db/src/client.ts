import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export interface CreatePrismaOptions {
  /** Defaults to DATABASE_URL. */
  connectionString?: string;
  /** Pool size per process (default 10). */
  max?: number;
}

/** Creates a Prisma client backed by node-postgres (Prisma 7 driver adapter). */
export function createPrisma(opts: CreatePrismaOptions = {}): PrismaClient {
  const connectionString = opts.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const adapter = new PrismaPg({ connectionString, max: opts.max ?? 10 });
  return new PrismaClient({ adapter });
}

export type { PrismaClient };
