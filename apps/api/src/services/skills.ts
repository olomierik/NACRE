/**
 * Skills marketplace API: public listings and scorecards, and the calls a connection (Claude,
 * the browser extension, any MCP client) makes with its key: run, read, pin, account.
 * The verification worker re-checks live skills every day.
 */
import {
  microsToDecimal,
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  MAX_SKILL_INPUT_CHARS,
} from '@aetherpay/core';
import {
  checkDueSkills,
  creditBalance,
  getSkillDetail,
  listSkills,
  mySkillSlugs,
  pinSkill,
  releaseStuckRuns,
  skillLimitsFor,
  SkillError,
  spentTodayMicros,
  useSkill,
  type PrismaClient,
  type SkillEngine,
} from '@aetherpay/db';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { requireApiKey, type AppVariables } from '../auth.js';
import type { Logger } from '../logger.js';
import { RateLimiter } from '../rate-limit.js';

type Env = { Variables: AppVariables };

export interface SkillRouteDeps {
  prisma: PrismaClient;
  engine: SkillEngine;
  siteUrl: string;
  rateLimit: MiddlewareHandler<Env>;
  parseBody: <T extends z.ZodType>(c: Context, schema: T) => Promise<z.output<T>>;
  now?: () => Date;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const runBody = z.object({
  input: z.string().max(MAX_SKILL_INPUT_CHARS),
  idempotencyKey: z.string().max(200).optional(),
  /** Where the call came from (shown to sellers as aggregate stats). */
  channel: z.enum(['connector', 'extension']).optional(),
});
const pinBody = z.object({ pinned: z.boolean(), idempotencyKey: z.string().max(200).optional() });

/** SkillError → HTTP error with its code. */
export function skillHttpError(c: Context, err: unknown) {
  if (err instanceof SkillError)
    return c.json({ error: { code: err.code, message: err.message } }, err.status);
  throw err;
}

function slugOr404(raw: string): string {
  if (!SLUG.test(raw)) throw new HTTPException(404, { message: 'No such skill' });
  return raw;
}

export function registerSkillRoutes(app: Hono<Env>, deps: SkillRouteDeps): void {
  const { prisma, engine } = deps;
  const now = deps.now ?? (() => new Date());
  const site = deps.siteUrl.replace(/\/+$/, '');

  // --- Public ----------------------------------------------------------------------------
  app.get('/v1/skills', async (c) => {
    const category = c.req.query('category');
    const q = c.req.query('q');
    const limit = Number(c.req.query('limit') ?? '50');
    const skills = await listSkills(prisma, {
      siteUrl: site,
      now: now(),
      limit: Number.isInteger(limit) && limit > 0 ? limit : 50,
      ...(q ? { q } : {}),
      ...(category && (SKILL_CATEGORIES as readonly string[]).includes(category)
        ? { category }
        : {}),
    });
    c.header('Cache-Control', 'public, max-age=30');
    return c.json({ skills });
  });

  app.get('/v1/skills/categories', (c) => {
    c.header('Cache-Control', 'public, max-age=3600');
    return c.json({
      categories: SKILL_CATEGORIES.map((id) => ({ id, label: SKILL_CATEGORY_LABELS[id] })),
    });
  });

  app.get('/v1/skills/:slug', async (c) => {
    const skill = await getSkillDetail(prisma, slugOr404(c.req.param('slug')), {
      siteUrl: site,
      now: now(),
    });
    if (!skill) throw new HTTPException(404, { message: 'No such skill' });
    c.header('Cache-Control', 'public, max-age=30');
    return c.json({ skill });
  });

  // --- A connection's calls (agent key, issued through OAuth) ------------------------------
  const agent = new Hono<Env>();
  agent.use('*', requireApiKey(prisma, 'agent'), deps.rateLimit);

  const use = (mode: 'run' | 'read') => async (c: Context<Env>) => {
    const slug = slugOr404(c.req.param('slug') ?? '');
    const body =
      mode === 'run' ? await deps.parseBody(c, runBody) : { input: '', channel: undefined };
    const { projectId, agentId } = c.var.auth;
    try {
      const r = await useSkill(prisma, engine, {
        slug,
        input: body.input,
        buyerProjectId: projectId,
        agentId,
        mode,
        channel:
          body.channel ??
          (c.req.header('x-privex-client') === 'extension' ? 'extension' : 'connector'),
        now: now(),
      });
      return c.json(r);
    } catch (err) {
      return skillHttpError(c, err);
    }
  };
  agent.post('/skills/:slug/run', use('run'));
  agent.post('/skills/:slug/read', use('read'));

  agent.post('/skills/:slug/pin', async (c) => {
    const body = await deps.parseBody(c, pinBody);
    try {
      await pinSkill(
        prisma,
        c.var.auth.agentId as string,
        slugOr404(c.req.param('slug')),
        body.pinned,
      );
      return c.json({ ok: true });
    } catch (err) {
      return skillHttpError(c, err);
    }
  });

  agent.get('/skills/mine', async (c) => {
    const slugs = await mySkillSlugs(prisma, c.var.auth.agentId as string);
    if (slugs.length === 0) return c.json({ skills: [] });
    const all = await listSkills(prisma, { siteUrl: site, now: now(), limit: 200 });
    const bySlug = new Map(all.map((s) => [s.slug, s]));
    return c.json({ skills: slugs.flatMap((s) => bySlug.get(s) ?? []) });
  });

  agent.get('/skills/account', async (c) => {
    const { projectId, agentId } = c.var.auth;
    const id = agentId as string;
    const [balance, limits, spent, project, conn] = await Promise.all([
      creditBalance(prisma, projectId),
      skillLimitsFor(prisma, id),
      spentTodayMicros(prisma, id, now()),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } }),
      prisma.agent.findUniqueOrThrow({ where: { id }, select: { name: true } }),
    ]);
    return c.json({
      project: project.name,
      connection: conn.name,
      creditUsd: microsToDecimal(balance),
      spentTodayUsd: microsToDecimal(spent),
      dailyLimitUsd: microsToDecimal(limits.dailyCapMicros),
      maxPerRunUsd: microsToDecimal(limits.maxPerRunMicros),
      manageUrl: `${site}/projects/${projectId}/connect`,
    });
  });

  app.route('/v1/agent', agent);
}

/** Re-checks live skills (the platform grades every test) and refunds runs that were cut off. */
export function startSkillWorker(opts: {
  prisma: PrismaClient;
  engine: SkillEngine;
  logger: Logger;
  intervalMs?: number;
}): { stop: () => Promise<void> } {
  const state = { stopped: false };
  const isStopped = (): boolean => state.stopped;
  let current: Promise<unknown> = Promise.resolve();
  const tick = async () => {
    if (isStopped()) return;
    current = releaseStuckRuns(opts.prisma)
      .then((n) => {
        if (n > 0) opts.logger.warn({ released: n }, 'skill runs cut off, charges released');
        return checkDueSkills(opts.prisma, opts.engine);
      })
      .then((n) => {
        if (n > 0) opts.logger.info({ checked: n }, 'skill checks');
      })
      .catch((err: unknown) => {
        opts.logger.error({ err }, 'skill checks failed');
      });
    await current;
    if (!isStopped()) setTimeout(() => void tick(), opts.intervalMs ?? 10 * 60_000).unref();
  };
  void tick();
  return {
    stop: async () => {
      state.stopped = true;
      await current;
    },
  };
}

/** Per-IP limiter for unauthenticated endpoints that write (OAuth registration). */
export function ipRateLimit(perSecond: number, burst: number): MiddlewareHandler {
  const limiter = new RateLimiter(perSecond, burst);
  return async (c, next) => {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
      c.req.header('x-real-ip') ??
      'local';
    if (!limiter.take(ip)) throw new HTTPException(429, { message: 'Too many requests' });
    await next();
  };
}
