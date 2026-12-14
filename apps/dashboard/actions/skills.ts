'use server';

import {
  isValidCodeChallenge,
  parseUsd,
  skillImportSchema,
  skillTestSchema,
  type SkillCheck,
  type SkillDraftInput,
} from '@aetherpay/core';
import {
  addSkillTest,
  canStartCheck,
  BillingError,
  checkRedirect,
  connectionAgent,
  createAuthorizationCode,
  importSkills,
  publishSkill,
  recordCreditTopUp,
  requestPayout,
  resolveOAuthClient,
  rotateSkillSecret,
  runSkillChecks,
  saveSkillDraft,
  setSkillLimits,
  settlePayout,
  SkillError,
  suspendSkill,
  unlistSkill,
  useSkill,
  viemPlanReader,
  loadEncryptionKey,
} from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { audit, requireProject, requireUser } from '@/lib/access';
import { prisma } from '@/lib/db';
import { treasuryAddress } from '@/lib/plan';
import { API_URL, fetchClientMetadata, isPlatformAdmin, skillEngine } from '@/lib/skills';
import { fail, str, type ActionState } from './state';

export interface TryState extends ActionState {
  output?: string;
  meta?: string;
}

function skillFail(err: unknown): ActionState {
  if (err instanceof SkillError || err instanceof BillingError) return { error: err.message };
  return fail(err);
}

async function userWallet(userId: string): Promise<`0x${string}` | null> {
  const a = await prisma.account.findFirst({
    where: { userId, provider: 'wallet' },
    select: { providerAccountId: true },
  });
  const addr = a?.providerAccountId ?? '';
  return /^0x[0-9a-fA-F]{40}$/.test(addr) ? (addr as `0x${string}`) : null;
}

// ---------------------------------------------------------------- try it (buyers)

export async function trySkill(slug: string, _prev: TryState, form: FormData): Promise<TryState> {
  try {
    const projectId = str(form, 'projectId');
    if (!projectId) return { error: 'Pick the project that pays for the run.' };
    await requireProject(projectId, 'ADMIN');
    const r = await useSkill(prisma, skillEngine(), {
      slug,
      input: typeof form.get('input') === 'string' ? (form.get('input') as string) : '',
      buyerProjectId: projectId,
      agentId: null,
      mode: 'run',
      channel: 'web',
    });
    const cost = r.trial
      ? `Free trial run (${String(r.trialsLeft)} left)`
      : r.chargedUsd === '0'
        ? 'Free'
        : `Charged $${r.chargedUsd}`;
    if (!r.ok)
      return { error: `The run failed: ${r.error ?? 'unknown error'}. You were not charged.` };
    return {
      output: r.output ?? '',
      meta: `${cost} · ${String(r.ms)} ms · credit left $${r.balanceUsd}`,
    };
  } catch (err) {
    return skillFail(err);
  }
}

// ---------------------------------------------------------------- seller console

function draftFrom(form: FormData): SkillDraftInput {
  const kind = str(form, 'kind') === 'ENDPOINT' ? 'ENDPOINT' : 'INSTRUCTIONS';
  const endpointUrl = str(form, 'endpointUrl');
  return {
    name: str(form, 'name'),
    summary: str(form, 'summary'),
    description: str(form, 'description'),
    category: str(form, 'category') as SkillDraftInput['category'],
    kind,
    instructions:
      typeof form.get('instructions') === 'string' ? (form.get('instructions') as string) : '',
    ...(kind === 'ENDPOINT' && endpointUrl ? { endpointUrl } : {}),
    inputHint: str(form, 'inputHint'),
    priceUsd: str(form, 'priceUsd') || '0',
    freeTrialRuns: Number(str(form, 'freeTrialRuns') || '3'),
  };
}

export async function createSkill(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  let id: string;
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const r = await saveSkillDraft(prisma, loadEncryptionKey(), {
      projectId,
      slug: str(form, 'slug').toLowerCase(),
      draft: draftFrom(form),
    });
    id = r.skill.id;
    await audit(projectId, user.id, 'skill.created', id);
    if (r.secret) {
      return {
        ok: 'Skill saved as a draft. Add test cases next.',
        secret: r.secret,
      };
    }
  } catch (err) {
    return skillFail(err);
  }
  redirect(`/projects/${projectId}/skills/${id}`);
}

/** Adds skills from a JSON file. The daily checker tests the ones that go live. */
export async function importSkillFile(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) return { error: 'Choose a file first.' };
    if (file.size > 900_000) return { error: 'The file is too large (900 KB at most).' };
    let raw: unknown;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      return { error: 'That file is not valid JSON.' };
    }
    const parsed = skillImportSchema.safeParse(raw);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return { error: `${i?.path.join('.') ?? 'file'}: ${i?.message ?? 'invalid'}` };
    }
    const r = await importSkills(prisma, loadEncryptionKey(), {
      projectId,
      file: parsed.data,
      publish: form.get('publish') === 'on',
    });
    await audit(projectId, user.id, 'skill.imported', undefined, {
      added: r.added.map((s) => s.slug),
      skipped: r.skipped,
    });
    revalidatePath(`/projects/${projectId}/skills`);
    const live = r.added.filter((s) => s.live).length;
    return {
      ok: [
        `${String(r.added.length)} added${live ? `, ${String(live)} live` : ''}.`,
        r.skipped.length ? `Skipped, address already used: ${r.skipped.join(', ')}.` : '',
        live ? 'Their tests run within the hour.' : '',
      ]
        .filter(Boolean)
        .join(' '),
    };
  } catch (err) {
    return skillFail(err);
  }
}

export async function updateSkill(
  projectId: string,
  skillId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const r = await saveSkillDraft(prisma, loadEncryptionKey(), {
      projectId,
      skillId,
      draft: draftFrom(form),
    });
    await audit(projectId, user.id, 'skill.draft_saved', skillId);
    revalidatePath(`/projects/${projectId}/skills/${skillId}`);
    return {
      ok: 'Draft saved. Buyers keep the live version until you publish.',
      ...(r.secret ? { secret: r.secret } : {}),
    };
  } catch (err) {
    return skillFail(err);
  }
}

function lines(form: FormData, key: string): string[] {
  return str(form, key)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 20);
}

/** The test form's simple fields, turned into checks. */
function checksFrom(form: FormData): SkillCheck[] {
  const checks: SkillCheck[] = [];
  const must = lines(form, 'mustContain');
  if (must.length) checks.push({ type: 'contains_all', values: must });
  for (const v of lines(form, 'mustNotContain')) checks.push({ type: 'not_contains', value: v });
  if (form.get('jsonValid') === 'on') checks.push({ type: 'json_valid' });
  const path = str(form, 'jsonPath');
  if (path) {
    const raw = str(form, 'jsonValue');
    let value: string | number | boolean | null = raw;
    if (raw === 'true' || raw === 'false') value = raw === 'true';
    else if (raw === 'null') value = null;
    else if (raw !== '' && !Number.isNaN(Number(raw))) value = Number(raw);
    checks.push({ type: 'json_field_equals', path, value });
  }
  const minLen = Number(str(form, 'minLength'));
  if (minLen > 0) checks.push({ type: 'min_length', chars: Math.floor(minLen) });
  const maxLen = Number(str(form, 'maxLength'));
  if (maxLen > 0) checks.push({ type: 'max_length', chars: Math.floor(maxLen) });
  const maxMs = Number(str(form, 'maxSeconds'));
  if (maxMs > 0) checks.push({ type: 'max_ms', ms: Math.round(maxMs * 1000) });
  return checks;
}

export async function addTest(
  projectId: string,
  skillId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    await requireProject(projectId, 'ADMIN');
    const skill = await prisma.skill.findFirst({ where: { id: skillId, projectId } });
    if (!skill) return { error: 'Skill not found' };
    const parsed = skillTestSchema.safeParse({
      name: str(form, 'name'),
      input: typeof form.get('input') === 'string' ? (form.get('input') as string) : '',
      checks: checksFrom(form),
      hidden: form.get('hidden') === 'on',
    });
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return {
        error:
          i?.path[0] === 'checks'
            ? 'Add at least one thing the output must do (and at most 10).'
            : `${i?.path.join('.') ?? 'test'}: ${i?.message ?? 'invalid'}`,
      };
    }
    await addSkillTest(prisma, { skillId, source: 'SELLER', ...parsed.data });
    revalidatePath(`/projects/${projectId}/skills/${skillId}`);
    return { ok: 'Test added.' };
  } catch (err) {
    return skillFail(err);
  }
}

export async function deleteTest(
  projectId: string,
  skillId: string,
  testId: string,
): Promise<void> {
  await requireProject(projectId, 'ADMIN');
  await prisma.skillTest.deleteMany({
    where: { id: testId, source: 'SELLER', skill: { id: skillId, projectId } },
  });
  revalidatePath(`/projects/${projectId}/skills/${skillId}`);
}

export async function checkDraft(
  projectId: string,
  skillId: string,
  _prev: ActionState,
): Promise<ActionState> {
  try {
    await requireProject(projectId, 'ADMIN');
    const skill = await prisma.skill.findFirst({ where: { id: skillId, projectId } });
    if (!skill) return { error: 'Skill not found' };
    const recent = await prisma.skillCheckRun.count({
      where: { skillId, versionId: null, startedAt: { gte: new Date(Date.now() - 3_600_000) } },
    });
    if (recent >= 10) return { error: 'You can check a draft 10 times an hour.' };
    if (!(await canStartCheck(prisma, projectId)))
      return { error: 'This project has used today’s checks. Try again tomorrow.' };
    const run = await runSkillChecks(prisma, skillEngine(), { skillId, target: 'draft' });
    revalidatePath(`/projects/${projectId}/skills/${skillId}`);
    return run.error
      ? { error: run.error }
      : { ok: `${String(run.passed)} of ${String(run.total)} tests passed.` };
  } catch (err) {
    return skillFail(err);
  }
}

export async function publish(
  projectId: string,
  skillId: string,
  _prev: ActionState,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const v = await publishSkill(prisma, { projectId, skillId });
    await audit(projectId, user.id, 'skill.published', skillId, { version: v.number });
    // The platform's own check of the version buyers now get; its result sets the badge.
    // `after` keeps the request alive for it; the API's worker checks it if this is cut off.
    if (await canStartCheck(prisma, projectId))
      after(() =>
        runSkillChecks(prisma, skillEngine(), { skillId, target: 'live' }).catch(() => undefined),
      );
    revalidatePath(`/projects/${projectId}/skills/${skillId}`);
    revalidatePath('/skills');
    return { ok: `Version ${String(v.number)} is live. The platform is checking it now.` };
  } catch (err) {
    return skillFail(err);
  }
}

export async function unlist(projectId: string, skillId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await unlistSkill(prisma, projectId, skillId);
  await audit(projectId, user.id, 'skill.unlisted', skillId);
  revalidatePath(`/projects/${projectId}/skills/${skillId}`);
  revalidatePath('/skills');
}

export async function rotateSecret(
  projectId: string,
  skillId: string,
  _prev: ActionState,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const secret = await rotateSkillSecret(prisma, loadEncryptionKey(), projectId, skillId);
    await audit(projectId, user.id, 'skill.secret_rotated', skillId);
    return { ok: 'New signing secret. The old one stops working now.', secret };
  } catch (err) {
    return skillFail(err);
  }
}

export async function withdraw(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'OWNER');
    const amountMicros = parseUsd(str(form, 'amountUsd') || '0');
    await requestPayout(prisma, {
      projectId,
      userId: user.id,
      address: str(form, 'address'),
      amountMicros,
    });
    revalidatePath(`/projects/${projectId}/skills`);
    return { ok: 'Payout requested. USDC is usually sent within 2 business days.' };
  } catch (err) {
    return skillFail(err);
  }
}

// ---------------------------------------------------------------- connections and credit

export async function saveLimits(
  projectId: string,
  agentId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const agent = await prisma.agent.findFirst({ where: { id: agentId, projectId } });
    if (!agent) return { error: 'Connection not found' };
    const daily = parseUsd(str(form, 'dailyUsd') || '0');
    const perRun = parseUsd(str(form, 'perRunUsd') || '0');
    if (daily > 10_000_000_000n || perRun > daily)
      return {
        error: 'Per run must be at most the daily limit (and the daily limit at most $10,000).',
      };
    await setSkillLimits(prisma, agentId, { dailyCapMicros: daily, maxPerRunMicros: perRun });
    await audit(projectId, user.id, 'skills.limits_set', agentId, {
      dailyMicros: daily.toString(),
      perRunMicros: perRun.toString(),
    });
    revalidatePath(`/projects/${projectId}/connect`);
    return { ok: 'Limits saved.' };
  } catch (err) {
    return skillFail(err);
  }
}

export async function disconnect(projectId: string, agentId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.apiKey.updateMany({
    where: { projectId, agentId, oauthClientId: { not: null }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await audit(projectId, user.id, 'oauth.disconnected', agentId);
  revalidatePath(`/projects/${projectId}/connect`);
}

export async function confirmTopUp(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const treasury = treasuryAddress();
    if (!treasury) return { error: 'Top-ups are not open yet.' };
    const payer = await userWallet(user.id);
    if (!payer) return { error: 'Sign in with a wallet to top up.' };
    const r = await recordCreditTopUp(prisma, viemPlanReader(), {
      projectId,
      userId: user.id,
      chainId: Number(str(form, 'chainId')),
      txHash: str(form, 'txHash'),
      treasury,
      payer,
    });
    revalidatePath(`/projects/${projectId}/connect`);
    return {
      ok: `Added $${(Number(r.amountMicros) / 1e6).toFixed(2)}. Credit: $${(Number(r.balanceMicros) / 1e6).toFixed(2)}.`,
    };
  } catch (err) {
    return skillFail(err);
  }
}

// ---------------------------------------------------------------- OAuth consent

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  resource: string | null;
}

/** Where to send the user back with an error (only for a known client and redirect). */
function errorRedirect(req: AuthorizeRequest, error: string): string {
  const u = new URL(req.redirectUri);
  u.searchParams.set('error', error);
  if (req.state) u.searchParams.set('state', req.state);
  u.searchParams.set('iss', API_URL);
  return u.toString();
}

async function verifiedRequest(form: FormData): Promise<{ req: AuthorizeRequest; name: string }> {
  const req: AuthorizeRequest = {
    clientId: str(form, 'client_id'),
    redirectUri: str(form, 'redirect_uri'),
    codeChallenge: str(form, 'code_challenge'),
    state: str(form, 'state'),
    resource: str(form, 'resource') || null,
  };
  const client = await resolveOAuthClient(prisma, req.clientId, fetchClientMetadata);
  if (!client || !checkRedirect(client, req.redirectUri))
    throw new Error('This app is not registered for that address.');
  if (!isValidCodeChallenge(req.codeChallenge)) throw new Error('Missing PKCE code challenge.');
  return { req, name: client.name };
}

export async function approveConnection(form: FormData): Promise<void> {
  const user = await requireUser();
  const { req, name } = await verifiedRequest(form);
  const projectId = str(form, 'projectId');
  await requireProject(projectId, 'ADMIN');
  const agent = await connectionAgent(prisma, projectId, name);
  const code = await createAuthorizationCode(prisma, {
    clientId: req.clientId,
    redirectUri: req.redirectUri,
    codeChallenge: req.codeChallenge,
    projectId,
    agentId: agent.id,
    userId: user.id,
    resource: req.resource,
  });
  await audit(projectId, user.id, 'oauth.approved', agent.id, { client: name });
  const u = new URL(req.redirectUri);
  u.searchParams.set('code', code);
  if (req.state) u.searchParams.set('state', req.state);
  u.searchParams.set('iss', API_URL);
  redirect(u.toString());
}

export async function denyConnection(form: FormData): Promise<void> {
  await requireUser();
  const { req } = await verifiedRequest(form);
  redirect(errorRedirect(req, 'access_denied'));
}

// ---------------------------------------------------------------- platform admin

async function requireAdmin() {
  const user = await requireUser();
  if (!(await isPlatformAdmin(user.id, user.email))) throw new Error('Platform admins only');
  return user;
}

export async function adminSuspend(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireAdmin();
    const reason = str(form, 'reason');
    await suspendSkill(prisma, str(form, 'slug'), reason || null);
    revalidatePath('/admin/skills');
    revalidatePath('/skills');
    return { ok: reason ? 'Skill taken down.' : 'Takedown cleared; the seller can publish again.' };
  } catch (err) {
    return skillFail(err);
  }
}

export async function adminAddTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireAdmin();
    const skill = await prisma.skill.findUnique({ where: { slug: str(form, 'slug') } });
    if (!skill) return { error: 'No such skill' };
    const parsed = skillTestSchema.safeParse({
      name: str(form, 'name') || 'Platform test',
      input: typeof form.get('input') === 'string' ? (form.get('input') as string) : '',
      checks: checksFrom(form),
      hidden: true,
    });
    if (!parsed.success) return { error: 'Add an input and at least one check.' };
    await addSkillTest(prisma, { skillId: skill.id, source: 'PLATFORM', ...parsed.data });
    if (skill.liveVersionId)
      after(() =>
        runSkillChecks(prisma, skillEngine(), { skillId: skill.id, target: 'live' }).catch(
          () => undefined,
        ),
      );
    revalidatePath('/admin/skills');
    return { ok: 'Hidden test added; the skill is being re-checked.' };
  } catch (err) {
    return skillFail(err);
  }
}

export async function adminSettlePayout(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireAdmin();
    const status = str(form, 'status') === 'REJECTED' ? 'REJECTED' : 'PAID';
    const tx = str(form, 'payoutTx');
    await settlePayout(prisma, {
      id: str(form, 'id'),
      status,
      ...(tx ? { payoutTx: tx } : {}),
      ...(str(form, 'note') ? { note: str(form, 'note') } : {}),
    });
    revalidatePath('/admin/skills');
    return {
      ok: status === 'PAID' ? 'Marked paid.' : 'Rejected; the earnings return to the seller.',
    };
  } catch (err) {
    return skillFail(err);
  }
}
