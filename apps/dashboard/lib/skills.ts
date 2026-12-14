import 'server-only';
import { lookup } from 'node:dns/promises';
import { isPublicAddress, parseUsd, validateOutboundUrl, type SkillBadge } from '@aetherpay/core';
import {
  claudeSkillModel,
  dailyModelBudget,
  endpointPoster,
  loadEncryptionKey,
  type SkillEngine,
} from '@aetherpay/db';
import { prisma } from '@/lib/db';

export const SITE_URL = (process.env.AUTH_URL ?? 'https://privex.world').replace(/\/+$/, '');
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'https://api.privex.world').replace(
  /\/+$/,
  '',
);
/** The one link that gives Claude (or any MCP client) the whole marketplace. */
export const CONNECTOR_URL = `${API_URL}/mcp/skills`;

/** Most the Claude key may cost per 24 hours (shared with the API, through the database). */
export const DAILY_MODEL_BUDGET = parseUsd(process.env.SKILLS_DAILY_BUDGET_USD ?? '5');

let engine: SkillEngine | undefined;
/** Runs skills from the website ("Try it", the seller's draft checks). */
export function skillEngine(): SkillEngine {
  const key = process.env.SKILLS_ANTHROPIC_API_KEY;
  engine ??= {
    model: key
      ? claudeSkillModel({
          apiKey: key,
          model: process.env.SKILLS_MODEL ?? 'claude-opus-5-5',
          budget: dailyModelBudget(prisma, DAILY_MODEL_BUDGET),
          // Netlify ends a request after 60 seconds.
          timeoutMs: 45_000,
        })
      : null,
    post: endpointPoster({ allowPrivate: process.env.WEBHOOK_ALLOW_PRIVATE_URLS === 'true' }),
    encryptionKey: loadEncryptionKey(),
  };
  return engine;
}

/**
 * Fetches an OAuth client metadata document (the client_id is its https URL). Refuses
 * private addresses and redirects; small and quick.
 */
export async function fetchClientMetadata(raw: string): Promise<unknown> {
  const url = validateOutboundUrl(raw, false);
  const addrs = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  if (addrs.length === 0 || addrs.some((a) => !isPublicAddress(a.address)))
    throw new Error('Client metadata host is not public');
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Client metadata: HTTP ${String(res.status)}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new Error('Client metadata too large');
  return JSON.parse(text) as unknown;
}

/** Projects the user can spend from or sell in (admin or owner). */
export async function editableProjects(userId: string) {
  const rows = await prisma.projectMember.findMany({
    where: { userId, role: { in: ['ADMIN', 'OWNER'] } },
    include: { project: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((r) => r.project);
}

/** Platform admins: comma-separated wallet addresses or emails in PLATFORM_ADMINS. */
export async function isPlatformAdmin(userId: string, email: string | null): Promise<boolean> {
  const list = (process.env.PLATFORM_ADMINS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) return false;
  if (email && list.includes(email.toLowerCase())) return true;
  const wallets = await prisma.account.findMany({
    where: { userId, provider: 'wallet' },
    select: { providerAccountId: true },
  });
  return wallets.some((w) => list.includes(w.providerAccountId.toLowerCase()));
}

export const BADGE_TONE: Record<SkillBadge, 'good' | 'info' | 'neutral' | 'critical'> = {
  verified: 'good',
  tested: 'info',
  untested: 'neutral',
  failing: 'critical',
};
