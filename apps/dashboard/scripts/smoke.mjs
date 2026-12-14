/* eslint-disable no-console -- a command-line script; its output is the report */
/* global caches, getComputedStyle, window -- inside the functions that run in the test browser */
/**
 * Smoke test of the built dashboard: signs in with a throwaway wallet (real Sign-In with
 * Ethereum), then opens every page and fails on any error.
 *
 * Needs a test database with migrations applied, and `next build` output:
 *   SMOKE_DATABASE_URL=postgresql://… AETHERPAY_ENCRYPTION_KEY=… AUTH_SECRET=… pnpm smoke
 *
 * SMOKE_DATABASE_URL (not DATABASE_URL) so it can never run against a real database by
 * accident; only a local host is accepted.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createPrisma } from '@aetherpay/db';
import { chromium } from 'playwright-core';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createSiweMessage } from 'viem/siwe';

const PORT = 3199;
const ORIGIN = `http://localhost:${PORT}`;
const dbUrl = process.env.SMOKE_DATABASE_URL;
if (!dbUrl) throw new Error('SMOKE_DATABASE_URL is not set');
if (!['localhost', '127.0.0.1'].includes(new URL(dbUrl).hostname)) {
  throw new Error('SMOKE_DATABASE_URL must point at a local test database');
}
const prisma = createPrisma({ connectionString: dbUrl, max: 4 });

const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
const server = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT)], {
  env: { ...process.env, DATABASE_URL: dbUrl, AUTH_URL: ORIGIN, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
for (const stream of [server.stdout, server.stderr]) {
  stream.on('data', (chunk) => {
    log += String(chunk);
  });
}

const failures = [];
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${ORIGIN}/terms`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('next start did not answer within 60 s');
}

/** One browser session: keeps cookies, never follows redirects. */
class Session {
  cookies = new Map();

  async request(path, init = {}) {
    const res = await fetch(new URL(path, ORIGIN), {
      ...init,
      redirect: 'manual',
      headers: {
        ...init.headers,
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      },
      signal: AbortSignal.timeout(60_000),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';', 1)[0];
      const eq = pair.indexOf('=');
      this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return res;
  }

  /** Signs in as a new throwaway wallet. Returns the callback response. */
  async signIn(account, signer = account) {
    const nonce = randomBytes(16).toString('hex');
    await prisma.verificationToken.create({
      data: { identifier: 'siwe', token: nonce, expires: new Date(Date.now() + 600_000) },
    });
    const message = createSiweMessage({
      domain: new URL(ORIGIN).host,
      address: account.address,
      uri: ORIGIN,
      version: '1',
      chainId: 8453,
      nonce,
      issuedAt: new Date(),
    });
    const { csrfToken } = await (await this.request('/api/auth/csrf')).json();
    const signature = await signer.signMessage({ message });
    await this.request('/api/auth/callback/wallet', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrfToken, message, signature }),
    });
    const session = await (await this.request('/api/auth/session')).json();
    return session?.user?.id ?? null;
  }
}

/** Server-render errors leave a digest in the HTML even when the status is 200. */
function renderError(html) {
  const digests = [...html.matchAll(/data-dgst="([^"]+)"/g)].map((m) => m[1]);
  const real = digests.filter((d) => d !== 'BAILOUT_TO_CLIENT_SIDE_RENDERING');
  if (real.length) return `digest ${real.join(', ')}`;
  return html.includes('Application error') ? 'Application error' : null;
}

async function opens(session, path) {
  const res = await session.request(path);
  const html = await res.text();
  const error = renderError(html);
  check(res.status === 200 && !error, `${path} → ${res.status}${error ? ` (${error})` : ''}`);
}

/** Clicks Allow on the consent page in a real browser; returns where the app was sent. */
async function approveInBrowser(session, path) {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const context = await browser.newContext();
    await context.addCookies(
      [...session.cookies].map(([name, value]) => ({ name, value, url: ORIGIN })),
    );
    const page = await context.newPage();
    let landed = '';
    await page.route('https://client.example/**', (route) => {
      landed = route.request().url();
      return route.fulfill({ status: 200, body: 'ok' });
    });
    await page.goto(`${ORIGIN}${path}`);
    await page.getByRole('button', { name: 'Allow' }).click();
    for (let i = 0; i < 150 && !landed; i++) await page.waitForTimeout(100);
    return landed;
  } finally {
    await browser.close();
  }
}

/** Signs in through the real connect window, in a real browser (the runner's Chrome). */
async function browserSignIn() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await extensionWallet(await browser.newContext());
    await passkeyWallet(await browser.newContext());
  } finally {
    await browser.close();
  }
}

/** A browser-extension wallet (announced as EIP-6963 says), signing with a throwaway key. */
async function extensionWallet(context) {
  const account = privateKeyToAccount(generatePrivateKey());
  const page = await context.newPage();
  await page.exposeFunction('smokeSign', (raw) => account.signMessage({ message: { raw } }));
  await page.addInitScript((address) => {
    const provider = {
      request: ({ method, params }) => {
        if (method === 'eth_requestAccounts') return Promise.resolve([address]);
        if (method === 'eth_chainId') return Promise.resolve('0x2105');
        if (method === 'personal_sign') return window.smokeSign(params[0]);
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    };
    const info = { uuid: 'smoke', name: 'Smoke Wallet', icon: '', rdns: 'test.smoke' };
    const announce = () =>
      window.dispatchEvent(
        new CustomEvent('eip6963:announceProvider', { detail: { info, provider } }),
      );
    window.addEventListener('eip6963:requestProvider', announce);
  }, account.address);
  await page.goto(`${ORIGIN}/signin`);
  await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Smoke Wallet' }).click();
  await page.waitForURL('**/projects**', { timeout: 30_000 });
  check(true, 'an extension wallet signs in through the connect window');
  const user = await prisma.account.findFirstOrThrow({
    where: {
      provider: 'wallet',
      providerAccountId: { equals: account.address, mode: 'insensitive' },
    },
  });
  const { id } = await prisma.project.create({
    data: { name: 'Click test', members: { create: { userId: user.userId, role: 'OWNER' } } },
  });
  // Links load ahead once they are on screen, and this one starts below the fold.
  const loadedAhead = page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/projects/${id}/approvals`,
  );
  await page.goto(`${ORIGIN}/projects/${id}`);
  await page
    .locator('aside')
    .getByRole('link', { name: 'Approvals', exact: true })
    .scrollIntoViewIfNeeded();
  await loadedAhead;
  await clicksAnswerAtOnce(page);
}

/** With a server that takes 3 s, a click must still show something at once. */
async function clicksAnswerAtOnce(page) {
  const sidebar = page.locator('aside');
  await sidebar.getByText('Connected', { exact: true }).waitFor({ timeout: 10_000 });
  check(true, 'the sidebar knows the wallet is connected');
  await page.waitForLoadState('networkidle');
  await page.route('**/*', async (route) => {
    const h = route.request().headers();
    // Page data for a click (`rsc`), not the prefetches made before it.
    if (h.rsc && !h['next-router-prefetch']) await new Promise((r) => setTimeout(r, 3_000));
    await route.continue();
  });
  // Inside the app the sidebar stays; a public page has the site menu instead.
  for (const link of ['Approvals', 'Projects', 'Pricing']) {
    const before = await page.locator('h1').first().textContent();
    const started = Date.now();
    await sidebar.getByRole('link', { name: link, exact: true }).click();
    // The loading skeleton or the new page itself, whichever shows first.
    await page.waitForFunction(
      (old) => {
        const title = window.document.querySelector('h1')?.textContent;
        return window.document.querySelector('main [role=status]') || (title && title !== old);
      },
      before,
      { timeout: 10_000 },
    );
    const ms = Date.now() - started;
    check(ms < 1_500, `${link} answers the click while the server is slow (${String(ms)} ms)`);
    if (link !== 'Pricing')
      check(await sidebar.isVisible(), 'the sidebar stays while a page loads');
    await page.locator('h1').first().waitFor({ timeout: 15_000 });
  }
  await page.unroute('**/*');
}

/**
 * The passkey wallet, up to its pop-up (a passkey itself needs a person). The wallet is
 * remembered as connected; the pop-up is stubbed and recorded with whether a click opened it.
 */
async function passkeyWallet(context) {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const address = '0x1111111111111111111111111111111111111111';
    localStorage.setItem('-CBWSDK:SignerConfigurator:SignerType', 'scw');
    localStorage.setItem('-CBWSDK:SCWStateManager:accounts', JSON.stringify([address]));
    window.smokePopups = [];
    // As after a real connect pop-up: the first click no longer counts.
    const real = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userActivation').get;
    Object.defineProperty(navigator, 'userActivation', { get: () => ({ isActive: false }) });
    window.open = (url) => {
      const clicked = real.call(navigator).isActive;
      window.smokePopups.push({ host: new URL(url).host, clicked });
      return { closed: false, focus() {}, close() {}, postMessage() {} };
    };
  });
  await page.goto(`${ORIGIN}/signin`);
  const connect = page.locator('main').getByRole('button', { name: 'Connect wallet' });
  const passkey = page.getByRole('button', { name: /Passkey wallet/ });
  const dialog = page.getByRole('dialog');
  const signIn = dialog.getByRole('button', { name: 'Sign in' });
  await connect.click();
  await passkey.click();
  await signIn.waitFor({ timeout: 30_000 });
  const popups = () => page.evaluate(() => window.smokePopups);
  check((await popups()).length === 0, 'the passkey wallet waits for a click before signing');
  // Longer than a click stays valid in Chrome (5 s), so only the new click can count.
  await page.waitForTimeout(6_000);
  await signIn.click();
  await page.waitForFunction(() => window.smokePopups.length > 0, null, { timeout: 10_000 });
  const [popup] = await popups();
  check(
    popup.host === 'keys.coinbase.com' && popup.clicked,
    'the Sign in click opens the passkey pop-up',
  );
  await dialog.getByRole('button', { name: 'Close' }).click();
  await connect.click();
  check(await passkey.isEnabled(), 'closing the window halfway lets you start again');
}

/**
 * Every page on a small and a usual phone: nothing wider than the screen, no field that makes
 * Safari zoom, and the tab bar works. SMOKE_SHOTS=<folder> also saves a picture of each page.
 */
async function phones(session, paths) {
  const shots = process.env.SMOKE_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const width of [320, 390]) {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        isMobile: true,
        hasTouch: true,
      });
      await context.addCookies(
        [...session.cookies].map(([name, value]) => ({ name, value, url: ORIGIN })),
      );
      const page = await context.newPage();
      for (const path of paths) {
        await page.goto(`${ORIGIN}${path}`, { waitUntil: 'load' });
        // The loading skeleton has no title: wait for the page itself, then its late parts.
        await page.locator('h1').first().waitFor({ timeout: 30_000 });
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
        const found = await page.evaluate(() => {
          const { scrollWidth, clientWidth } = window.document.documentElement;
          const fields = [...window.document.querySelectorAll('input, select, textarea')].filter(
            (f) =>
              !['checkbox', 'radio', 'hidden'].includes(f.type) &&
              parseFloat(getComputedStyle(f).fontSize) < 16,
          );
          return { scrollWidth, clientWidth, small: fields.length };
        });
        const fits = found.scrollWidth <= found.clientWidth + 1;
        check(
          fits && found.small === 0,
          `${path} on a ${width} px phone (${found.scrollWidth} px wide, ${found.small} small fields)`,
        );
        if (shots && width === 390) {
          const name = path.replace(/[^a-z]+/gi, '-').replace(/^-|-$/g, '') || 'home';
          await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
        }
      }
      if (width === 390) await worksLikeAnApp(page, shots);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function worksLikeAnApp(page, shots) {
  await page.goto(ORIGIN);
  const tabs = page.getByRole('navigation', { name: 'Main' });
  await tabs.getByRole('link', { name: 'Vaults' }).tap();
  await page.waitForURL('**/vaults', { timeout: 30_000 });
  check(true, 'the Vaults tab opens the vaults');
  await tabs.getByRole('button', { name: 'Menu' }).tap();
  const pricing = page.locator('aside:visible').getByRole('link', { name: 'Pricing' });
  await pricing.waitFor({ timeout: 10_000 });
  if (shots) await page.screenshot({ path: `${shots}/app-menu.png` });
  await pricing.tap();
  await page.waitForURL('**/pricing', { timeout: 30_000 });
  await page.locator('aside:visible').waitFor({ state: 'detached', timeout: 10_000 });
  check(true, 'the menu opens a page and closes');

  const manifest = await (await fetch(`${ORIGIN}/manifest.webmanifest`)).json();
  check(manifest.display === 'standalone', 'the app manifest opens without browser bars');
  for (const src of [...manifest.icons.map((i) => i.src), '/apple-icon.png']) {
    const type = (await fetch(`${ORIGIN}${src}`)).headers.get('content-type');
    check(type === 'image/png', `${src} is a picture`);
  }
  await page.goto(ORIGIN);
  for (const tag of [
    'link[rel="manifest"]',
    'link[rel="apple-touch-icon"]',
    'meta[name="mobile-web-app-capable"]',
  ]) {
    check((await page.locator(`head ${tag}`).count()) > 0, `phones find ${tag} in the head`);
  }
}

/** Last: stops the server, because a browser's offline switch does not reach its worker. */
async function withoutConnection() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.goto(`${ORIGIN}/terms`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      while (!(await caches.match('/offline.html'))) await new Promise((r) => setTimeout(r, 100));
    });
    const stopped = new Promise((done) => server.once('exit', done));
    server.kill();
    await stopped;
    await page.goto(`${ORIGIN}/guarantees`);
    const title = page.getByRole('heading', { name: 'You are offline' });
    await title.waitFor({ timeout: 10_000 });
    check(true, 'without a connection the app says so');
  } finally {
    await browser.close();
  }
}

async function seed(userId) {
  const project = await prisma.project.create({
    data: { name: 'Smoke project', members: { create: { userId, role: 'OWNER' } } },
  });
  const agent = await prisma.agent.create({ data: { projectId: project.id, name: 'smoke-bot' } });
  const vault = (data) =>
    prisma.vault.create({ data: { projectId: project.id, agentId: agent.id, ...data } });
  const spendRules = { policy: { limits: { perRequest: '1', daily: '20' } }, approvalAbove: '5' };
  const draft = await vault({ name: 'Draft', kind: 'SPEND', rules: spendRules });
  const sealed = await vault({
    name: 'Sealed',
    kind: 'SPEND',
    rules: spendRules,
    sealedAt: new Date(Date.now() - 1000),
    sealedUntil: new Date(Date.now() + 86_400_000),
  });
  const provider = await prisma.provider.create({
    data: {
      projectId: project.id,
      name: 'Smoke APIs',
      ownerAddress: privateKeyToAccount(generatePrivateKey()).address,
    },
  });
  const guarantee = await prisma.guarantee.create({
    data: {
      providerId: provider.id,
      name: 'Smoke forecast',
      endpointUrl: 'https://api.example.com/v1/forecast',
      healthUrl: 'https://api.example.com/bonded/health',
      signerAddress: provider.ownerAddress,
      terms: {
        uptimeTargetBps: 9990,
        p95LatencyMs: 800,
        maxErrorRateBps: 100,
        maxSchemaFailBps: 100,
        payoutMultiple: 10,
        epochCapUsd: '250',
        minBondUsd: '1000',
        epochSeconds: 3600,
      },
    },
  });
  const skill = await prisma.skill.create({
    data: {
      projectId: project.id,
      slug: `smoke-skill-${randomBytes(4).toString('hex')}`,
      name: 'Smoke skill',
      summary: 'Shouts the input back in capitals',
      category: 'writing',
      kind: 'INSTRUCTIONS',
      instructions: 'Rewrite the input in capital letters.',
      inputHint: 'Any text',
      priceMicros: 50_000n,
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
      instructions: skill.instructions,
      inputHint: skill.inputHint,
      priceMicros: skill.priceMicros,
      freeTrialRuns: 3,
      fingerprint: 'f'.repeat(64),
    },
  });
  await prisma.skillTest.create({
    data: {
      skillId: skill.id,
      name: 'shouts',
      input: 'hello',
      checks: [{ type: 'contains', value: 'HELLO' }],
    },
  });
  await prisma.skill.update({
    where: { id: skill.id },
    data: { status: 'LIVE', liveVersionId: version.id },
  });
  const client = await prisma.oAuthClient.create({
    data: {
      id: `pxc_smoke${randomBytes(6).toString('hex')}`,
      name: 'Smoke client',
      redirectUris: ['https://client.example/callback'],
    },
  });
  return { project, agent, vaults: [draft, sealed], guarantee, skill, client };
}

const DESK = [
  '',
  '/agents',
  '/vaults',
  '/guarantees',
  '/connect',
  '/skills',
  '/approvals',
  '/alerts',
  '/plan',
  '/listings',
  '/transactions',
  '/policies',
  '/keys',
  '/webhooks',
  '/facilitators',
  '/settings',
];
const PUBLIC = [
  '/',
  '/skills',
  '/skills?q=invoice',
  '/guarantees',
  '/payouts',
  `/payouts?address=${privateKeyToAccount(generatePrivateKey()).address}`,
  '/services',
  '/leaderboard',
  '/developers',
  '/pricing',
  '/status',
  '/stats',
  '/terms',
  '/privacy',
  '/signin',
];

try {
  await waitForServer();
  const visitor = new Session();
  for (const path of PUBLIC) await opens(visitor, path);
  const gate = await visitor.request('/go/vaults');
  check(gate.headers.get('location')?.includes('/signin') === true, 'visitors are sent to sign in');

  const owner = new Session();
  const userId = await owner.signIn(privateKeyToAccount(generatePrivateKey()));
  check(Boolean(userId), 'a wallet signature signs in');
  if (!userId) throw new Error('cannot continue without a session');

  await opens(owner, '/projects');
  const { project, agent, vaults, guarantee, skill, client } = await seed(userId);
  const base = `/projects/${project.id}`;
  for (const path of DESK) await opens(owner, `${base}${path}`);
  await opens(owner, `${base}/skills/${skill.id}`);
  await opens(owner, `/skills/${skill.slug}`);
  await opens(visitor, `/skills/${skill.slug}`);
  const authorize = `/oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: client.id,
    redirect_uri: 'https://client.example/callback',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'xyz',
    scope: 'skills',
  }).toString()}`;
  const consentGate = await visitor.request(authorize);
  check(
    consentGate.headers.get('location')?.includes('/signin?next=') === true,
    'connecting an app asks visitors to sign in first',
  );
  const consent = await owner.request(authorize);
  const consentHtml = await consent.text();
  check(
    consent.status === 200 && consentHtml.includes('Smoke client') && consentHtml.includes('Allow'),
    'the consent page names the app',
  );
  const badClient = await owner.request(
    authorize.replace('redirect_uri=https', 'redirect_uri=https%3A%2F%2Fevil.example%2F'),
  );
  check(
    badClient.status === 200 && !badClient.headers.get('location'),
    'an unregistered redirect is refused without redirecting',
  );
  const landed = new URL((await approveInBrowser(owner, authorize)) || 'about:blank');
  const code = landed.searchParams.get('code') ?? '';
  check(
    landed.origin === 'https://client.example' &&
      code.startsWith('pxa_') &&
      landed.searchParams.get('state') === 'xyz',
    'Allow sends the app back with a code',
  );
  const issued = await prisma.oAuthCode.count({
    where: { clientId: client.id, projectId: project.id },
  });
  check(issued === 1, 'the code is stored for the chosen project');
  await opens(owner, `${base}/agents/${agent.id}`);
  for (const v of vaults) await opens(owner, `${base}/vaults/${v.id}`);
  await opens(owner, `${base}/guarantees/${guarantee.id}`);
  await phones(owner, [
    ...PUBLIC.filter((p) => p !== '/signin'),
    '/projects',
    ...DESK.map((p) => `${base}${p}`),
    `${base}/agents/${agent.id}`,
    ...vaults.map((v) => `${base}/vaults/${v.id}`),
    `${base}/guarantees/${guarantee.id}`,
    `${base}/skills/${skill.id}`,
    `/skills/${skill.slug}`,
  ]);
  const go = await owner.request('/go/vaults');
  check(
    go.headers.get('location')?.endsWith(`${base}/vaults`) === true,
    '/go/vaults opens the desk',
  );

  const victim = privateKeyToAccount(generatePrivateKey());
  const forger = privateKeyToAccount(generatePrivateKey());
  check((await new Session().signIn(victim, forger)) === null, 'a forged signature is refused');

  const stranger = new Session();
  await stranger.signIn(forger);
  const peek = await stranger.request(`${base}/vaults`);
  const peeked = await peek.text();
  check(!peeked.includes('Smoke project'), "another wallet cannot open someone's project");

  await browserSignIn();
  await withoutConnection();
} catch (e) {
  check(false, e instanceof Error ? e.message : String(e));
} finally {
  server.kill();
  await prisma.$disconnect();
}

if (failures.length) {
  console.error(`\n${failures.length} failed. Server log:\n${log.slice(-6000)}`);
  process.exit(1);
}
console.log('\nAll pages work.');
process.exit(0);
