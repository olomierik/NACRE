import 'server-only';
import { createPrisma, type PrismaClient } from '@aetherpay/db';

// One client per server process (survives Next.js dev hot reloads).
const g = globalThis as unknown as { __aetherpayPrisma?: PrismaClient };
export const prisma: PrismaClient = (g.__aetherpayPrisma ??= createPrisma());
