import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { skillDraftSchema, skillTestSchema, verifySkillRequest } from '@aetherpay/core';
import Anthropic from '@anthropic-ai/sdk';
import {
  addSkillTest,
  checkDueSkills,
  claudeSkillModel,
  dailyModelBudget,
  endpointPoster,
  importSkills,
  modelSpentMicros,
  publishSkill,
  releaseStuckRuns,
  runSkillChecks,
  saveSkillDraft,
  setSkillLimits,
  SkillError,
  type SkillEngine,
  type SkillModel,
} from '@aetherpay/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAgent,
  call,
  createFixture,
  db,
  ENCRYPTION_KEY,
  resetDb,
  startApi,
  type RunningApi,
} from './helpers.js';

/** A stand-in for Claude: upper-cases the input, or fails when asked to. */
const fakeModel: SkillModel = {
  name: 'fake',
  complete: (instructions, input) => {
    if (input.includes('FAIL')) return Promise.reject(new SkillError('AI_FAILED', 'model failed'));
    return Promise.resolve(`${instructions.slice(0, 5)}|${input.toUpperCase()}`);
  },
};

let seller: Server;
let sellerUrl = '';
let sellerSecret = '';
const sellerCalls: { body: string; ok: boolean }[] = [];

let api: RunningApi;
const engine: SkillEngine = {
  model: fakeModel,
  post: endpointPoster({ allowPrivate: true, timeoutMs: 5000 }),
  encryptionKey: ENCRYPTION_KEY,
};

beforeAll(async () => {
  seller = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const ok = verifySkillRequest(
        sellerSecret,
        body,
        req.headers['privex-skill-signature'] as string,
      );
      sellerCalls.push({ body, ok });
      if (!ok) {
        res.writeHead(401).end('bad signature');
        return;
      }
      const { input } = JSON.parse(body) as { input: string };
      if (input === 'boom') {
        res.writeHead(500).end('seller error');
        return;
      }
      if (input === 'bad input') {
        res.writeHead(400).end('cannot read that');
        return;
      }
      if (input === 'hang up') {
        res.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ output: JSON.stringify({ words: input.split(' ').length }) }));
    });
  });
  await new Promise<void>((r) => seller.listen(0, '127.0.0.1', r));
  sellerUrl = `http://127.0.0.1:${String((seller.address() as AddressInfo).port)}/skill`;
  api = await startApi([], { skillEngine: engine, dashboardUrl: 'https://privex.test' });
});

afterAll(async () => {
  await api.close();
  await new Promise<void>((r) =>
    seller.close(() => {
      r();
    }),
  );
});

beforeEach(async () => {
  await resetDb();
  sellerCalls.length = 0;
});

async function credit(projectId: string, usd: number) {
  await db().creditEntry.create({
    data: { projectId, kind: 'ADJUSTMENT', amountMicros: BigInt(Math.round(usd * 1e6)) },
  });
}

async function listInstructionSkill(
  projectId: string,
  opts: { slug?: string; price?: string; trials?: number } = {},
) {
  const { skill } = await saveSkillDraft(db(), ENCRYPTION_KEY, {
    projectId,
    slug: opts.slug ?? 'shout-it',
    draft: {
      name: 'Shout it',
      summary: 'Turns any text into capital letters',
      category: 'writing',
      kind: 'INSTRUCTIONS',
      instructions: 'Rewrite the input in capital letters and nothing else.',
      inputHint: 'Any text',
      priceUsd: opts.price ?? '0.10',
      freeTrialRuns: opts.trials ?? 1,
    },
  });
  await addSkillTest(db(), {
    skillId: skill.id,
    source: 'SELLER',
    name: 'shouts',
    input: 'hello there',
    checks: [{ type: 'contains', value: 'HELLO THERE', caseSensitive: true }],
    hidden: false,
  });
  await addSkillTest(db(), {
    skillId: skill.id,
    source: 'SELLER',
    name: 'secret case',
    input: 'quiet please',
    checks: [{ type: 'contains', value: 'QUIET' }],
    hidden: true,
  });
  await publishSkill(db(), { projectId, skillId: skill.id });
  return skill;
}

async function listEndpointSkill(projectId: string) {
  const saved = await saveSkillDraft(db(), ENCRYPTION_KEY, {
    projectId,
    slug: 'word-count',
    draft: {
      name: 'Word count',
      summary: 'Counts the words in a text, as JSON',
      category: 'data-extraction',
      kind: 'ENDPOINT',
      endpointUrl: 'https://seller.example/skill',
      inputHint: 'Any text',
      priceUsd: '0.05',
      freeTrialRuns: 0,
    },
  });
  expect(saved.secret).toMatch(/^sksec_/);
  sellerSecret = saved.secret ?? '';
  // Tests reach the seller on localhost; drafts only accept https.
  await db().skill.update({ where: { id: saved.skill.id }, data: { endpointUrl: sellerUrl } });
  await addSkillTest(db(), {
    skillId: saved.skill.id,
    source: 'SELLER',
    name: 'counts',
    input: 'one two three',
    checks: [{ type: 'json_field_equals', path: 'words', value: 3 }],
    hidden: false,
  });
  await publishSkill(db(), { projectId, skillId: saved.skill.id });
  return saved.skill;
}

async function ledger(projectId: string | null, kind: string) {
  const rows = await db().creditEntry.findMany({
    where: { projectId, kind: kind as 'CHARGE' },
  });
  return rows.reduce((s, r) => s + r.amountMicros, 0n);
}

describe('skills marketplace API', () => {
  it('lists live skills and hides private details', async () => {
    const sellerFx = await createFixture();
    await listInstructionSkill(sellerFx.projectId);
    await db().skill.create({
      data: {
        projectId: sellerFx.projectId,
        slug: 'a-draft',
        name: 'Draft',
        summary: 'Not published yet at all',
        category: 'writing',
        kind: 'INSTRUCTIONS',
        inputHint: 'x',
        priceMicros: 0n,
      },
    });

    const list = await call(api, 'GET', '/v1/skills', undefined);
    expect(list.status).toBe(200);
    const skills = list.json.skills as { slug: string; priceUsd: string; url: string }[];
    expect(skills.map((s) => s.slug)).toEqual(['shout-it']);
    expect(skills[0]?.priceUsd).toBe('0.1');
    expect(skills[0]?.url).toBe('https://privex.test/skills/shout-it');

    const search = await call(api, 'GET', '/v1/skills?q=capital', undefined);
    expect((search.json.skills as unknown[]).length).toBe(1);
    const none = await call(api, 'GET', '/v1/skills?q=zebra', undefined);
    expect((none.json.skills as unknown[]).length).toBe(0);

    const detail = await call(api, 'GET', '/v1/skills/shout-it', undefined);
    const d = detail.json.skill as Record<string, unknown>;
    expect(d.tests).toEqual([
      {
        name: 'shouts',
        input: 'hello there',
        checks: [{ type: 'contains', value: 'HELLO THERE', caseSensitive: true }],
      },
    ]);
    expect(d.hiddenTests).toBe(1);
    expect(JSON.stringify(d)).not.toContain('Rewrite the input');
    expect((await call(api, 'GET', '/v1/skills/a-draft', undefined)).status).toBe(404);
    expect((await call(api, 'GET', '/v1/skills/categories', undefined)).status).toBe(200);
  });

  it('runs with a free trial, then charges and splits 85/15', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    await listInstructionSkill(sellerFx.projectId, { price: '0.10', trials: 1 });
    await credit(buyer.projectId, 1);

    const first = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'make noise',
    });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
      ok: true,
      output: 'Rewri|MAKE NOISE',
      trial: true,
      chargedUsd: '0',
      trialsLeft: 0,
      balanceUsd: '1',
    });

    const second = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'again',
    });
    expect(second.json).toMatchObject({
      ok: true,
      trial: false,
      chargedUsd: '0.1',
      balanceUsd: '0.9',
    });
    expect(await ledger(sellerFx.projectId, 'EARNING')).toBe(85_000n);
    expect(await ledger(null, 'FEE')).toBe(15_000n);
    expect(await ledger(buyer.projectId, 'CHARGE')).toBe(-100_000n);

    const runs = await db().skillRun.findMany({ where: { buyerProjectId: buyer.projectId } });
    expect(runs.every((r) => r.channel === 'connector')).toBe(true);
  });

  it('leaves runs by the seller, from any of their projects, out of real use', async () => {
    const sellerFx = await createFixture();
    const sellersOther = await createFixture();
    const buyer = await createFixture();
    const join = async (email: string, projectIds: string[]) => {
      const user = await db().user.create({ data: { email } });
      await db().projectMember.createMany({
        data: projectIds.map((projectId) => ({ projectId, userId: user.id })),
      });
    };
    await join('seller@example.com', [sellerFx.projectId, sellersOther.projectId]);
    await join('buyer@example.com', [buyer.projectId]);
    await listInstructionSkill(sellerFx.projectId, { price: '0', trials: 0 });
    const run = (key: string, input: string) =>
      call(api, 'POST', '/v1/agent/skills/shout-it/run', key, { input });
    const shown = async () => {
      const r = await call(api, 'GET', '/v1/skills/shout-it', undefined);
      return (r.json.skill as { usage30d: unknown }).usage30d;
    };

    await run(sellerFx.agentKey, 'mine');
    await run(sellersOther.agentKey, 'also mine');
    expect(await shown()).toMatchObject({ uses: 0, runs: 0, successPct: null });

    await run(buyer.agentKey, 'theirs');
    await run(buyer.agentKey, 'please FAIL');
    expect(await shown()).toMatchObject({ uses: 2, runs: 2, successPct: 50 });

    // Older than 30 days: no longer counted.
    await db().skillRun.updateMany({
      where: { buyerProjectId: buyer.projectId, ok: false },
      data: { createdAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    expect(await shown()).toMatchObject({ uses: 1, runs: 1, successPct: 100 });
  });

  it('does not charge or use a trial when the run fails', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    await listInstructionSkill(sellerFx.projectId, { price: '0.10', trials: 1 });
    await credit(buyer.projectId, 1);

    const failed = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'please FAIL',
    });
    expect(failed.status).toBe(200);
    expect(failed.json).toMatchObject({ ok: false, output: null, chargedUsd: '0', trialsLeft: 1 });

    const trial = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'ok now',
    });
    expect(trial.json).toMatchObject({ ok: true, trial: true });
    const paidFail = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'FAIL again',
    });
    expect(paidFail.json).toMatchObject({ ok: false, chargedUsd: '0', balanceUsd: '1' });
    expect(await ledger(buyer.projectId, 'CHARGE')).toBe(0n);
  });

  it('reading instructions charges once a day and is free for the seller', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    await listInstructionSkill(sellerFx.projectId, { price: '0.20', trials: 0 });
    await credit(buyer.projectId, 1);

    const read = await call(api, 'POST', '/v1/agent/skills/shout-it/read', buyer.agentKey);
    expect(read.json).toMatchObject({ ok: true, chargedUsd: '0.2' });
    expect(read.json.output).toContain('Rewrite the input in capital letters');
    expect(read.json.output).toContain('Input this skill expects: Any text');
    const again = await call(api, 'POST', '/v1/agent/skills/shout-it/read', buyer.agentKey);
    expect(again.json).toMatchObject({ ok: true, chargedUsd: '0', balanceUsd: '0.8' });

    const own = await call(api, 'POST', '/v1/agent/skills/shout-it/run', sellerFx.agentKey, {
      input: 'mine',
    });
    expect(own.json).toMatchObject({ ok: true, chargedUsd: '0', trial: false });
  });

  it('enforces credit, per-run and daily limits', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    await listInstructionSkill(sellerFx.projectId, { price: '0.50', trials: 0 });

    const broke = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'x',
    });
    expect(broke.status).toBe(402);
    expect((broke.json.error as { code: string }).code).toBe('INSUFFICIENT_CREDIT');

    await credit(buyer.projectId, 10);
    await setSkillLimits(db(), buyer.agentId, {
      dailyCapMicros: 1_200_000n,
      maxPerRunMicros: 400_000n,
    });
    const tooPricey = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'x',
    });
    expect((tooPricey.json.error as { code: string }).code).toBe('PRICE_ABOVE_LIMIT');

    await setSkillLimits(db(), buyer.agentId, {
      dailyCapMicros: 1_200_000n,
      maxPerRunMicros: 1_000_000n,
    });
    for (let i = 0; i < 2; i++) {
      const ok = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
        input: 'x',
      });
      expect(ok.json.ok).toBe(true);
    }
    const capped = await call(api, 'POST', '/v1/agent/skills/shout-it/run', buyer.agentKey, {
      input: 'x',
    });
    expect((capped.json.error as { code: string }).code).toBe('DAILY_CAP');

    // Another connection of the same project has its own daily limit.
    const other = await addAgent(buyer.projectId, 'extension');
    const viaOther = await call(api, 'POST', '/v1/agent/skills/shout-it/run', other.agentKey, {
      input: 'x',
    });
    expect(viaOther.json.ok).toBe(true);

    const account = await call(api, 'GET', '/v1/agent/skills/account', buyer.agentKey);
    expect(account.json).toMatchObject({
      creditUsd: '8.5',
      spentTodayUsd: '1',
      dailyLimitUsd: '1.2',
      maxPerRunUsd: '1',
      manageUrl: `https://privex.test/projects/${buyer.projectId}/connect`,
    });
  });

  it('calls seller endpoints with a signed request', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    await listEndpointSkill(sellerFx.projectId);
    await credit(buyer.projectId, 1);

    const res = await fetch(`${api.url}/v1/agent/skills/word-count/run`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${buyer.agentKey}`,
        'Content-Type': 'application/json',
        'x-privex-client': 'extension',
      },
      body: JSON.stringify({ input: 'a b c d' }),
    });
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({ ok: true, output: '{"words":4}', chargedUsd: '0.05' });
    expect(sellerCalls).toHaveLength(1);
    expect(sellerCalls[0]?.ok).toBe(true);
    const sent = JSON.parse(sellerCalls[0]?.body ?? '{}') as Record<string, unknown>;
    expect(sent).toMatchObject({ skill: 'word-count', version: 1, test: false, input: 'a b c d' });
    const run = await db().skillRun.findFirstOrThrow({
      where: { buyerProjectId: buyer.projectId },
    });
    expect(run.channel).toBe('extension');

    const boom = await call(api, 'POST', '/v1/agent/skills/word-count/run', buyer.agentKey, {
      input: 'boom',
    });
    expect(boom.json).toMatchObject({ ok: false, chargedUsd: '0' });

    // Only failures a buyer cannot cause with a bad input are the seller's.
    for (const [input, fault] of [
      ['boom', 'SELLER'],
      ['hang up', 'SELLER'],
      ['bad input', 'UNCLEAR'],
    ] as const) {
      if (input !== 'boom')
        await call(api, 'POST', '/v1/agent/skills/word-count/run', buyer.agentKey, { input });
      const failed = await db().skillRun.findFirstOrThrow({
        where: { buyerProjectId: buyer.projectId },
        orderBy: { createdAt: 'desc' },
      });
      expect(failed).toMatchObject({ ok: false, fault, chargedMicros: 0n, heldMicros: 50_000n });
    }
    expect(run).toMatchObject({ fault: null, heldMicros: 50_000n });

    // Endpoint skills have no instructions to hand over.
    const read = await call(api, 'POST', '/v1/agent/skills/word-count/read', buyer.agentKey);
    expect((read.json.error as { code: string }).code).toBe('NOT_READABLE');
  });

  it('pins skills and lists them for the connection', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    await listInstructionSkill(sellerFx.projectId);
    const pin = await call(api, 'POST', '/v1/agent/skills/shout-it/pin', buyer.agentKey, {
      pinned: true,
    });
    expect(pin.json).toEqual({ ok: true });
    const mine = await call(api, 'GET', '/v1/agent/skills/mine', buyer.agentKey);
    expect((mine.json.skills as { slug: string }[]).map((s) => s.slug)).toEqual(['shout-it']);
    const missing = await call(api, 'POST', '/v1/agent/skills/nope-nope/pin', buyer.agentKey, {
      pinned: true,
    });
    expect(missing.status).toBe(404);
    expect((await call(api, 'GET', '/v1/agent/skills/mine', undefined)).status).toBe(401);
  });

  it('grades seller and hidden tests and shows the badge', async () => {
    const sellerFx = await createFixture();
    const skill = await listInstructionSkill(sellerFx.projectId);
    const ep = await listEndpointSkill(sellerFx.projectId);
    await addSkillTest(db(), {
      skillId: skill.id,
      source: 'PLATFORM',
      name: 'platform',
      input: 'abc',
      checks: [
        { type: 'contains', value: 'ABC' },
        { type: 'max_length', chars: 100 },
      ],
      hidden: true,
    });
    await addSkillTest(db(), {
      skillId: skill.id,
      source: 'SELLER',
      name: 'wrong on purpose',
      input: 'abc',
      checks: [{ type: 'equals', value: 'nope' }],
      hidden: false,
    });
    const check = await runSkillChecks(db(), engine, { skillId: skill.id, target: 'live' });
    expect(check).toMatchObject({ total: 4, passed: 3, hiddenTotal: 2, hiddenPassed: 2 });

    const epCheck = await runSkillChecks(db(), engine, { skillId: ep.id, target: 'live' });
    expect(epCheck).toMatchObject({ total: 1, passed: 1 });

    const detail = await call(api, 'GET', '/v1/skills/shout-it', undefined);
    const d = detail.json.skill as { badge: string; check: { passed: number; total: number } };
    expect(d.check).toMatchObject({ passed: 3, total: 4 });
    expect(d.badge).toBe('tested');
    const epDetail = await call(api, 'GET', '/v1/skills/word-count', undefined);
    expect((epDetail.json.skill as { badge: string }).badge).toBe('tested');
  });

  it('keeps every AI call inside the daily budget', async () => {
    const budget = dailyModelBudget(db(), 1_000_000n);
    // Free runs stop at half the budget; paid runs can use the rest.
    const free = await budget.reserve(400_000n, false);
    expect(free).not.toBeNull();
    expect(await budget.reserve(200_000n, false)).toBeNull();
    const both = await Promise.all([
      budget.reserve(500_000n, true),
      budget.reserve(500_000n, true),
    ]);
    expect(both.filter((x) => x !== null)).toHaveLength(1);
    // Settling to the real cost frees the rest.
    await budget.settle(free ?? '', 10_000n);
    expect(await modelSpentMicros(db())).toBe(510_000n);
    expect(await budget.reserve(400_000n, false)).not.toBeNull();
  });

  it('records what a Claude call cost and refuses calls over budget', async () => {
    let calls = 0;
    const client = new Anthropic({
      apiKey: 'test',
      fetch: () => {
        calls++;
        return Promise.resolve(
          Response.json({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-5',
            content: [{ type: 'text', text: 'done' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1000, output_tokens: 500 },
          }),
        );
      },
    });
    const model = claudeSkillModel({ client, budget: dailyModelBudget(db(), 1_000_000n) });
    expect(await model.complete('Do it', 'hi', { paid: true })).toBe('done');
    // 1000 × $4 + 500 × $20 per million tokens.
    expect(await modelSpentMicros(db())).toBe(14_000n);
    const tight = claudeSkillModel({ client, budget: dailyModelBudget(db(), 20_000n) });
    await expect(tight.complete('Do it', 'hi', { paid: true })).rejects.toMatchObject({
      code: 'MODEL_BUDGET',
    });
    expect(calls).toBe(1);
  });

  it('does not mark a skill as failing when the AI model is down', async () => {
    const sellerFx = await createFixture();
    const skill = await listInstructionSkill(sellerFx.projectId);
    expect(await checkDueSkills(db(), engine)).toBe(1);
    const down: SkillEngine = {
      ...engine,
      model: {
        name: 'down',
        complete: () => Promise.reject(new SkillError('MODEL_BUSY', 'busy', 503)),
      },
    };
    const run = await runSkillChecks(db(), down, { skillId: skill.id, target: 'live' });
    expect(run.error).toBe('busy');
    const detail = await call(api, 'GET', '/v1/skills/shout-it', undefined);
    expect(detail.json.skill).toMatchObject({ badge: 'tested', check: { passed: 2, total: 2 } });
    // Checked a moment ago: nothing is due until just before the badge would expire.
    expect(await checkDueSkills(db(), engine)).toBe(0);
    const in7Days = new Date(Date.now() + 6.5 * 86_400_000);
    expect(await checkDueSkills(db(), engine, { now: in7Days })).toBe(1);
  });

  it('gives the charge back when a run was cut off', async () => {
    const sellerFx = await createFixture();
    const buyer = await createFixture();
    const skill = await listInstructionSkill(sellerFx.projectId, { trials: 0 });
    await credit(buyer.projectId, 1);
    const live = await db().skill.findUniqueOrThrow({ where: { id: skill.id } });
    const stuck = await db().skillRun.create({
      data: {
        skillId: skill.id,
        versionId: live.liveVersionId ?? '',
        buyerProjectId: buyer.projectId,
        ok: false,
        mode: 'RUN',
        chargedMicros: 100_000n,
        createdAt: new Date(Date.now() - 3_600_000),
      },
    });
    await db().creditEntry.create({
      data: {
        projectId: buyer.projectId,
        kind: 'CHARGE',
        amountMicros: -100_000n,
        skillRunId: stuck.id,
      },
    });
    expect(await releaseStuckRuns(db())).toBe(1);
    expect(await ledger(buyer.projectId, 'CHARGE')).toBe(0n);
    const ended = await db().skillRun.findUniqueOrThrow({ where: { id: stuck.id } });
    expect(ended.fault).toBe('PLATFORM');
    expect(await releaseStuckRuns(db())).toBe(0);
  });

  it('imports a file of skills once, and lists them', async () => {
    const fx = await createFixture();
    const one = (slug: string) => ({
      slug,
      draft: skillDraftSchema.parse({
        name: `Skill ${slug}`,
        summary: 'Shouts the input back in capitals',
        category: 'writing',
        kind: 'INSTRUCTIONS',
        instructions: 'Rewrite the input in capital letters.',
        inputHint: 'Any text',
        priceUsd: '0.10',
      }),
      tests: [
        skillTestSchema.parse({
          name: 't',
          input: 'hi',
          checks: [{ type: 'contains', value: 'HI' }],
        }),
      ],
    });
    const input = { projectId: fx.projectId, publish: true };
    const first = await importSkills(db(), ENCRYPTION_KEY, {
      ...input,
      file: { skills: [one('import-a'), one('import-b')] },
    });
    expect(first.added.map((a) => [a.slug, a.live])).toEqual([
      ['import-a', true],
      ['import-b', true],
    ]);
    const again = await importSkills(db(), ENCRYPTION_KEY, {
      ...input,
      file: { skills: [one('import-b'), one('import-c')] },
    });
    expect(again.skipped).toEqual(['import-b']);
    expect(again.added.map((a) => a.slug)).toEqual(['import-c']);
    expect(await db().skillTest.count()).toBe(3);
    expect(await checkDueSkills(db(), engine)).toBe(3);
  });
});
