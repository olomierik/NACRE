import { microsToUsd } from '@nacre/shared';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { Holds } from '../../billing/holds.js';
import { appendLedger, ledgerBalance } from '../../billing/ledger.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../../lib/audit.js';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import type { RedisClient } from '../../lib/redis.js';
import { invalidateApiKeyCache } from '../inference/api-key-auth.js';

export interface AdminAccountDeps {
  db: Db;
  redis: RedisClient;
  holds: Holds;
  preHandler: preHandlerAsyncHookHandler[];
}

const PAGE = 50;
const DAY = 24 * 3600 * 1000;
const str = (v: bigint | null | undefined) => (v ?? 0n).toString();

/** A signed USD amount with up to 6 decimals, e.g. "25", "-3.50". Exact, no floats. */
const signedUsd = z
  .string()
  .trim()
  .regex(/^-?\d{1,9}(\.\d{1,6})?$/, 'Enter an amount like 25 or -3.50')
  .transform((s) => {
    const neg = s.startsWith('-');
    const [whole = '0', frac = ''] = (neg ? s.slice(1) : s).split('.');
    const micros = BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, '0'));
    return neg ? -micros : micros;
  })
  .refine((v) => v !== 0n, 'Amount cannot be zero');

export function adminAccountRoutes(app: FastifyInstance, deps: AdminAccountDeps): void {
  const { db } = deps;
  const opts = { preHandler: deps.preHandler };

  app.get('/api/admin/overview', opts, async () => {
    const since = new Date(Date.now() - DAY);
    const minerIds = (
      await db.provider.findMany({ where: { kind: 'miner' }, select: { id: true } })
    ).map((p) => p.id);
    const [users, accounts, suspended, usage, errors, byProvider, providers, minerUsage] =
      await Promise.all([
        db.user.count(),
        db.account.count(),
        db.account.count({ where: { status: 'suspended' } }),
        db.usageEvent.aggregate({
          where: { createdAt: { gte: since } },
          _count: true,
          _sum: { priceMicros: true, costMicros: true, platformFeeMicros: true },
        }),
        db.usageEvent.count({ where: { createdAt: { gte: since }, status: 'error' } }),
        db.usageEvent.groupBy({
          by: ['providerId', 'status'],
          where: { createdAt: { gte: since }, providerId: { not: null } },
          _count: { _all: true },
        }),
        db.provider.findMany({
          where: { kind: 'platform' },
          orderBy: { slug: 'asc' },
          select: {
            id: true,
            slug: true,
            name: true,
            status: true,
            resaleAllowed: true,
            platformKeyLast4: true,
          },
        }),
        db.usageEvent.aggregate({
          where: { createdAt: { gte: since }, providerId: { in: minerIds } },
          _count: true,
          _sum: { priceMicros: true, costMicros: true },
        }),
      ]);
    const revenue = usage._sum.priceMicros ?? 0n;
    const cost = usage._sum.costMicros ?? 0n;
    return {
      data: {
        users,
        accounts,
        suspendedAccounts: suspended,
        last24h: {
          requests: usage._count,
          errors,
          revenueMicros: str(revenue),
          costMicros: str(cost),
          byokFeeMicros: str(usage._sum.platformFeeMicros),
          grossMarginMicros: str(revenue - cost),
        },
        /** Requests served by miner endpoints: what developers paid and what miners earned. */
        miners24h: {
          requests: minerUsage._count,
          revenueMicros: str(minerUsage._sum.priceMicros),
          earnedMicros: str(minerUsage._sum.costMicros),
        },
        providers: providers.map((p) => {
          const rows = byProvider.filter((g) => g.providerId === p.id);
          const total = rows.reduce((n, g) => n + g._count._all, 0);
          const failed = rows
            .filter((g) => g.status === 'error')
            .reduce((n, g) => n + g._count._all, 0);
          return {
            slug: p.slug,
            name: p.name,
            status: p.status,
            resaleAllowed: p.resaleAllowed,
            hasPlatformKey: p.platformKeyLast4 !== null,
            requests24h: total,
            errors24h: failed,
          };
        }),
      },
    };
  });

  app.get('/api/admin/accounts', opts, async (req) => {
    const q = z
      .object({ q: z.string().trim().max(200).optional(), cursor: z.uuid().optional() })
      .parse(req.query);
    const term = q.q ?? '';
    const isId = z.uuid().safeParse(term).success;
    const where: Prisma.AccountWhereInput = term
      ? isId
        ? { id: term }
        : { owner: { email: { contains: term, mode: 'insensitive' } } }
      : {};
    const rows = await db.account.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: {
        owner: { select: { email: true, role: true } },
        settings: { select: { plan: true } },
      },
    });
    const page = rows.slice(0, PAGE);
    const ids = page.map((a) => a.id);
    const [balances, spend] = await Promise.all([
      db.ledgerEntry.groupBy({
        by: ['accountId'],
        where: { accountId: { in: ids } },
        _sum: { amountMicros: true },
      }),
      db.usageEvent.groupBy({
        by: ['accountId'],
        where: { accountId: { in: ids }, createdAt: { gte: new Date(Date.now() - 30 * DAY) } },
        _sum: { priceMicros: true },
        _count: { _all: true },
      }),
    ]);
    return {
      data: page.map((a) => {
        const s = spend.find((x) => x.accountId === a.id);
        return {
          id: a.id,
          name: a.name,
          status: a.status,
          ownerEmail: a.owner.email,
          ownerRole: a.owner.role,
          plan: a.settings?.plan ?? 'free',
          balanceMicros: str(balances.find((b) => b.accountId === a.id)?._sum.amountMicros),
          spend30dMicros: str(s?._sum.priceMicros),
          requests30d: s?._count._all ?? 0,
          createdAt: a.createdAt,
        };
      }),
      nextCursor: rows.length > PAGE ? (page.at(-1)?.id ?? null) : null,
    };
  });

  async function loadAccount(id: string) {
    const account = await db.account.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, email: true, role: true, createdAt: true } },
        settings: true,
      },
    });
    if (!account) {
      throw new AppError(404, 'not_found_error', 'Account not found', { code: 'not_found' });
    }
    return account;
  }

  app.get('/api/admin/accounts/:id', opts, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const account = await loadAccount(id);
    const [balance, held, keys, credentials, ledger, usage, auditRows] = await Promise.all([
      ledgerBalance(db, id),
      deps.holds.heldMicros(id),
      db.apiKey.findMany({
        where: { accountId: id },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          prefix: true,
          lastUsedAt: true,
          revokedAt: true,
          createdAt: true,
        },
      }),
      db.providerCredential.findMany({
        where: { accountId: id },
        select: {
          provider: { select: { slug: true, name: true } },
          last4: true,
          status: true,
          updatedAt: true,
        },
      }),
      db.ledgerEntry.findMany({
        where: { accountId: id },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
      db.usageEvent.aggregate({
        where: { accountId: id, createdAt: { gte: new Date(Date.now() - 30 * DAY) } },
        _count: true,
        _sum: { priceMicros: true, costMicros: true },
      }),
      db.auditLog.findMany({
        where: { accountId: id },
        orderBy: { createdAt: 'desc' },
        take: 25,
        include: { actor: { select: { email: true } } },
      }),
    ]);
    return {
      data: {
        id: account.id,
        name: account.name,
        status: account.status,
        createdAt: account.createdAt,
        creditLimitMicros: str(account.creditLimitMicros),
        owner: account.owner,
        plan: account.settings?.plan ?? 'free',
        subscriptionStatus: account.settings?.subscriptionStatus ?? null,
        stripeCustomerId: account.stripeCustomerId,
        balanceMicros: str(balance),
        heldMicros: str(held),
        usage30d: {
          requests: usage._count,
          spendMicros: str(usage._sum.priceMicros),
          costMicros: str(usage._sum.costMicros),
        },
        keys,
        providerKeys: credentials,
        ledger: ledger.map((l) => ({
          id: l.id,
          type: l.type,
          amountMicros: l.amountMicros.toString(),
          description: l.description,
          createdAt: l.createdAt,
        })),
        audit: auditRows.map((a) => ({
          id: a.id,
          action: a.action,
          actor: a.actor?.email ?? (a.ip === 'stripe' ? 'Stripe' : null),
          meta: a.meta,
          createdAt: a.createdAt,
        })),
      },
    };
  });

  app.post('/api/admin/accounts/:id/status', opts, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = z
      .object({
        status: z.enum(['active', 'suspended']),
        reason: z.string().trim().min(3, 'Give a reason (it goes in the audit log)').max(500),
      })
      .strict()
      .parse(req.body);
    await loadAccount(id);
    await db.account.update({ where: { id }, data: { status: body.status } });
    // Cached API-key lookups carry the account status; drop them so this applies now.
    const keys = await db.apiKey.findMany({ where: { accountId: id }, select: { hash: true } });
    await Promise.all(keys.map((k) => invalidateApiKeyCache(deps.redis, k.hash)));
    await audit(db, req, {
      action: body.status === 'suspended' ? 'admin.account.suspend' : 'admin.account.reactivate',
      accountId: id,
      target: id,
      meta: { reason: body.reason },
    });
    return { data: { id, status: body.status } };
  });

  app.post('/api/admin/accounts/:id/adjustments', opts, async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = z
      .object({
        amountUsd: signedUsd,
        reason: z
          .string()
          .trim()
          .min(3, 'Give a reason (it is shown on the customer’s ledger)')
          .max(200),
        /** Client-generated, so a double-submitted form credits once. */
        idempotencyKey: z.uuid(),
      })
      .strict()
      .parse(req.body);
    await loadAccount(id);
    const { created, entry } = await db.$transaction(async (tx) => {
      const r = await appendLedger(tx, {
        idempotencyKey: `admin-adjust:${body.idempotencyKey}`,
        accountId: id,
        type: 'adjustment',
        amountMicros: body.amountUsd,
        description: body.reason,
      });
      if (r.created) {
        await audit(tx, req, {
          action: 'admin.account.adjust_credit',
          accountId: id,
          target: r.entry.id,
          meta: { amountUsd: microsToUsd(body.amountUsd), reason: body.reason },
        });
      }
      return r;
    });
    if (created) await deps.holds.credit(id, body.amountUsd);
    return reply.status(created ? 201 : 200).send({
      data: { id: entry.id, amountMicros: entry.amountMicros.toString(), created },
    });
  });

  app.get('/api/admin/audit', opts, async (req) => {
    const q = z
      .object({
        cursor: z.uuid().optional(),
        accountId: z.uuid().optional(),
        action: z.string().max(80).optional(),
      })
      .parse(req.query);
    const rows = await db.auditLog.findMany({
      where: {
        ...(q.accountId ? { accountId: q.accountId } : {}),
        ...(q.action ? { action: { startsWith: q.action } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { actor: { select: { email: true } } },
    });
    const page = rows.slice(0, PAGE);
    return {
      data: page.map((a) => ({
        id: a.id,
        action: a.action,
        actor: a.actor?.email ?? (a.ip === 'stripe' ? 'Stripe' : a.ip === 'cli' ? 'CLI' : null),
        accountId: a.accountId,
        target: a.target,
        meta: a.meta,
        ip: a.ip,
        createdAt: a.createdAt,
      })),
      nextCursor: rows.length > PAGE ? (page.at(-1)?.id ?? null) : null,
    };
  });
}
