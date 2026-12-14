/* eslint-disable no-console -- a command-line script; its output is the report */
/* global chrome -- used inside the extension page (page.evaluate) */
/**
 * End-to-end test of the built extension in Chromium: starts the API against a local test
 * database, seeds a seller's endpoint skill and a connected buyer, loads the extension,
 * searches the marketplace in the side panel and runs the skill.
 *
 *   E2E_DATABASE_URL=postgresql://localhost/... CHROMIUM_PATH=/path/to/chrome-for-testing pnpm e2e
 *
 * Needs `pnpm build` in apps/api first, and the extension built with
 * EXTENSION_TEST_HOSTS=http://localhost:4199/* (done here).
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateApiKey, verifySkillRequest } from '@aetherpay/core';
import { createPrisma, encryptSecret } from '@aetherpay/db';
import { chromium } from 'playwright-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbUrl = process.env.E2E_DATABASE_URL;
if (!dbUrl) throw new Error('E2E_DATABASE_URL is not set');
if (!['localhost', '127.0.0.1'].includes(new URL(dbUrl).hostname))
  throw new Error('E2E_DATABASE_URL must point at a local test database');

const PORT = 4199;
const API = `http://localhost:${PORT}`;
const keyBytes = randomBytes(32);
const prisma = createPrisma({ connectionString: dbUrl, max: 4 });
const failures = [];
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}

// The seller's endpoint: counts words, and checks the platform's signature.
const secret = `sksec_${randomBytes(24).toString('base64url')}`;
let signedCalls = 0;
const seller = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (!verifySkillRequest(secret, body, req.headers['privex-skill-signature'])) {
      res.writeHead(401).end();
      return;
    }
    signedCalls++;
    const { input } = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ output: `words: ${input.trim().split(/\s+/).length}` }));
  });
});
await new Promise((r) => seller.listen(0, '127.0.0.1', r));
const sellerUrl = `http://127.0.0.1:${seller.address().port}/count`;

async function seed() {
  const tag = randomBytes(3).toString('hex');
  const sellerProject = await prisma.project.create({ data: { name: `E2E seller ${tag}` } });
  const skill = await prisma.skill.create({
    data: {
      projectId: sellerProject.id,
      slug: `e2e-word-count-${tag}`,
      name: `E2E word counter ${tag}`,
      summary: 'Counts the words in any text',
      category: 'productivity',
      kind: 'ENDPOINT',
      endpointUrl: sellerUrl,
      secretEnc: encryptSecret(secret, keyBytes),
      inputHint: 'Any text',
      priceMicros: 20_000n,
      freeTrialRuns: 1,
    },
  });
  const version = await prisma.skillVersion.create({
    data: {
      skillId: skill.id,
      number: 1,
      name: skill.name,
      summary: skill.summary,
      description: '',
      category: skill.category,
      kind: skill.kind,
      instructions: '',
      endpointUrl: sellerUrl,
      inputHint: skill.inputHint,
      priceMicros: skill.priceMicros,
      freeTrialRuns: 1,
      fingerprint: 'e'.repeat(64),
    },
  });
  await prisma.skill.update({
    where: { id: skill.id },
    data: { status: 'LIVE', liveVersionId: version.id },
  });
  const buyer = await prisma.project.create({ data: { name: `E2E buyer ${tag}` } });
  const agent = await prisma.agent.create({
    data: { projectId: buyer.id, name: 'Privex Skills extension (connected app)' },
  });
  const key = generateApiKey('agent');
  await prisma.apiKey.create({
    data: {
      projectId: buyer.id,
      agentId: agent.id,
      kind: 'AGENT',
      name: 'e2e',
      prefix: key.displayPrefix,
      hash: key.hash,
    },
  });
  await prisma.creditEntry.create({
    data: { projectId: buyer.id, kind: 'ADJUSTMENT', amountMicros: 1_000_000n },
  });
  return { skill, buyer, token: key.key };
}

const built = spawnSync(process.execPath, [join(root, 'scripts/build.mjs')], {
  env: { ...process.env, EXTENSION_TEST_HOSTS: `${API}/*` },
  stdio: 'inherit',
});
if (built.status !== 0) throw new Error('extension build failed');

const api = spawn(process.execPath, [join(root, '../api/dist/server.js')], {
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(PORT),
    DATABASE_URL: dbUrl,
    AETHERPAY_ENCRYPTION_KEY: keyBytes.toString('base64'),
    WEBHOOK_ALLOW_PRIVATE_URLS: 'true',
    RUN_WEBHOOK_WORKER: 'false',
    RUN_GUARANTEE_WORKER: 'false',
    RUN_SKILL_WORKER: 'false',
    LOG_LEVEL: 'warn',
    PUBLIC_API_URL: API,
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});

try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${API}/v1/skills/categories`)).ok) break;
    } catch {
      // starting
    }
    if (i > 60) throw new Error('API did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  const { skill, buyer, token } = await seed();
  const ext = join(root, 'dist');
  const context = await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(), 'ext-')), {
    // Branded Chrome ignores --load-extension; use Chromium (CHROMIUM_PATH to pick a binary).
    ...(process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : { channel: 'chromium' }),
    headless: true,
    viewport: { width: 400, height: 760 },
    deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  try {
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const id = new URL(worker.url()).host;
    check(Boolean(id), 'the extension loads and its background worker starts');

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${id}/sidepanel.html`);
    await panel.evaluate(
      ([apiUrl, t]) => chrome.storage.local.set({ apiUrl, token: t }),
      [API, token],
    );
    await panel.reload();
    await panel.getByText(new RegExp(`E2E buyer .*\\$1 credit`)).waitFor({ timeout: 15_000 });
    check(true, 'the panel shows the connected project and its credit');

    await panel.getByLabel('Search skills').fill('words');
    await panel.getByRole('button', { name: 'Search' }).click();
    const item = panel.getByText(skill.name);
    await item.waitFor({ timeout: 15_000 });
    check(true, 'search lists the skill with its scorecard');

    await item.click();
    await panel.locator('#d-input').fill('one two three four');
    await panel.getByRole('button', { name: 'Run', exact: true }).click();
    await panel.getByText('words: 4').waitFor({ timeout: 15_000 });
    const status = await panel.locator('#d-status').textContent();
    check(status?.includes('free try') === true, `the first run is a free try (${status})`);

    await panel.getByRole('button', { name: 'Run', exact: true }).click();
    await panel.locator('#d-status', { hasText: '$0.02' }).waitFor({ timeout: 15_000 });
    check(true, 'the second run is charged $0.02');
    if (process.env.E2E_SCREENSHOT) await panel.screenshot({ path: process.env.E2E_SCREENSHOT });
    check(signedCalls === 2, 'the seller received two signed requests');

    const runs = await prisma.skillRun.findMany({ where: { buyerProjectId: buyer.id } });
    check(
      runs.length === 2 && runs.every((r) => r.channel === 'extension' && r.ok),
      'runs are recorded as coming from the extension',
    );
  } finally {
    await context.close();
  }
} catch (e) {
  check(false, e instanceof Error ? e.message : String(e));
} finally {
  api.kill();
  seller.close();
  await prisma.$disconnect();
}

if (failures.length) {
  console.error(`\n${failures.length} failed.`);
  process.exit(1);
}
console.log('\nThe extension works end to end.');
