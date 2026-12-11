import 'server-only';
import { createPrisma, type PrismaClient } from '@aetherpay/db';

// One client per server process (survives Next.js dev hot reloads).
const g = globalThis as unknown as { __aetherpayPrisma?: PrismaClient };

function client(): PrismaClient {
  return (g.__aetherpayPrisma ??= createPrisma());
}

/**
 * Created on first use, not at import: `next build` imports server modules to collect
 * page data, and the build must not need DATABASE_URL.
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const c = client();
    const value: unknown = Reflect.get(c, prop, c);
    return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(c) : value;
  },
});
