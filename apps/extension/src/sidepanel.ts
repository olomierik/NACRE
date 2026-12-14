import { ApiError, BADGE_LABELS, scoreLine, SkillsApi, type SkillSummary } from './lib/api.js';
import { signIn } from './lib/oauth.js';
import {
  loadClientId,
  loadSettings,
  saveApiUrl,
  saveClientId,
  saveToken,
  takePendingText,
  type Settings,
} from './lib/store.js';

const MAX_INPUT = 50_000;

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

const ui = {
  account: $('account'),
  connect: $('connect') as HTMLButtonElement,
  listView: $('list-view'),
  detailView: $('detail-view'),
  searchForm: $('search-form') as HTMLFormElement,
  q: $('q') as HTMLInputElement,
  listNote: $('list-note'),
  skills: $('skills') as HTMLUListElement,
  back: $('back') as HTMLButtonElement,
  name: $('d-name'),
  summary: $('d-summary'),
  badge: $('d-badge'),
  score: $('d-score'),
  access: $('d-access') as HTMLUListElement,
  hint: $('d-hint'),
  input: $('d-input') as HTMLTextAreaElement,
  useSelection: $('use-selection') as HTMLButtonElement,
  usePage: $('use-page') as HTMLButtonElement,
  run: $('run') as HTMLButtonElement,
  pin: $('pin') as HTMLButtonElement,
  link: $('d-link') as HTMLAnchorElement,
  status: $('d-status'),
  output: $('d-output') as HTMLPreElement,
  copy: $('copy') as HTMLButtonElement,
  apiUrl: $('api-url') as HTMLInputElement,
  settingsForm: $('settings-form') as HTMLFormElement,
};

let settings: Settings;
let current: SkillSummary | null = null;
let pinned = new Set<string>();

function api(): SkillsApi {
  return new SkillsApi(settings.apiUrl, settings.token);
}

function setStatus(text: string, tone: 'error' | 'ok' | '' = ''): void {
  ui.status.textContent = text;
  ui.status.className = `small ${tone}`;
}

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Your connection was revoked. Click Connect to sign in again.';
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

// ------------------------------------------------------------------ account

async function refreshAccount(): Promise<void> {
  ui.connect.textContent = settings.token ? 'Disconnect' : 'Connect';
  if (!settings.token) {
    ui.account.textContent = 'Not connected';
    pinned = new Set();
    return;
  }
  try {
    const a = await api().account();
    ui.account.textContent = `${a.project} · $${a.creditUsd} credit`;
    ui.account.title = `Spent today $${a.spentTodayUsd} of $${a.dailyLimitUsd}; up to $${a.maxPerRunUsd} a run. Manage: ${a.manageUrl}`;
    pinned = new Set((await api().mine()).map((s) => s.slug));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      settings.token = null;
      await saveToken(null);
      ui.connect.textContent = 'Connect';
    }
    ui.account.textContent = message(err);
  }
}

async function connect(): Promise<void> {
  if (settings.token) {
    settings.token = null;
    await saveToken(null);
    await refreshAccount();
    return;
  }
  ui.connect.disabled = true;
  try {
    const origin = new URL(settings.apiUrl).origin;
    if (origin !== 'https://api.privex.world') {
      const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) throw new Error(`Allow access to ${origin} to connect`);
    }
    const token = await signIn(settings.apiUrl, {
      fetch: (...a) => fetch(...a),
      redirectUri: chrome.identity.getRedirectURL('oauth'),
      launch: async (url) => {
        const back = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
        if (!back) throw new Error('The sign-in window was closed');
        return back;
      },
      loadClientId,
      saveClientId,
    });
    settings.token = token;
    await saveToken(token);
    await refreshAccount();
  } catch (err) {
    ui.account.textContent = message(err);
  } finally {
    ui.connect.disabled = false;
  }
}

// ------------------------------------------------------------------ list

function skillItem(s: SkillSummary): HTMLLIElement {
  const li = document.createElement('li');
  li.tabIndex = 0;
  const top = document.createElement('div');
  top.className = 'top';
  const name = document.createElement('strong');
  name.textContent = `${pinned.has(s.slug) ? '★ ' : ''}${s.name}`;
  const badge = document.createElement('span');
  badge.className = `badge ${s.badge}`;
  badge.textContent = BADGE_LABELS[s.badge];
  top.append(name, badge);
  const summary = document.createElement('div');
  summary.className = 'dim';
  summary.textContent = s.summary;
  const score = document.createElement('div');
  score.className = 'dim mono';
  score.textContent = scoreLine(s);
  li.append(top, summary, score);
  const open = () => {
    showDetail(s);
  };
  li.addEventListener('click', open);
  li.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') open();
  });
  return li;
}

async function search(): Promise<void> {
  ui.listNote.textContent = 'Searching…';
  try {
    const skills = await api().search(ui.q.value);
    ui.skills.replaceChildren(...skills.map(skillItem));
    ui.listNote.textContent = skills.length
      ? ''
      : ui.q.value
        ? 'No skill matches yet.'
        : 'No skills listed yet.';
  } catch (err) {
    ui.listNote.textContent = message(err);
  }
}

// ------------------------------------------------------------------ detail

function showDetail(s: SkillSummary): void {
  current = s;
  ui.listView.hidden = true;
  ui.detailView.hidden = false;
  ui.name.textContent = s.name;
  ui.summary.textContent = `${s.summary} · by ${s.seller}`;
  ui.badge.textContent = BADGE_LABELS[s.badge];
  ui.badge.className = `badge ${s.badge}`;
  ui.score.textContent = scoreLine(s);
  ui.access.replaceChildren(
    ...s.access.map((a) => {
      const li = document.createElement('li');
      li.textContent = `· ${a}`;
      return li;
    }),
  );
  ui.hint.textContent = s.inputHint;
  ui.link.href = s.url;
  ui.pin.textContent = pinned.has(s.slug) ? 'Unpin' : 'Pin';
  ui.output.hidden = true;
  ui.copy.hidden = true;
  setStatus(
    s.priceUsd === '0'
      ? 'Free to use.'
      : `$${s.priceUsd} a use · ${String(s.freeTrialRuns)} free tries · failed runs are free.`,
  );
}

function showList(): void {
  current = null;
  ui.detailView.hidden = true;
  ui.listView.hidden = false;
}

async function pageText(selectionOnly: boolean): Promise<string> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) throw new Error('No page is open');
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (onlySelection: boolean) => {
      const sel = window.getSelection()?.toString() ?? '';
      return onlySelection ? sel : document.body.innerText;
    },
    args: [selectionOnly],
  });
  const text = typeof res?.result === 'string' ? res.result.trim() : '';
  if (!text)
    throw new Error(selectionOnly ? 'Select some text on the page first' : 'The page has no text');
  return text.slice(0, MAX_INPUT);
}

async function fill(selectionOnly: boolean): Promise<void> {
  try {
    ui.input.value = await pageText(selectionOnly);
    setStatus(`${String(ui.input.value.length)} characters from the page.`);
  } catch (err) {
    setStatus(
      `${message(err)}. If the page was open before the extension, click the toolbar button on it first.`,
      'error',
    );
  }
}

async function run(): Promise<void> {
  if (!current) return;
  if (!settings.token) {
    setStatus('Connect first: runs are paid from your project’s credit.', 'error');
    return;
  }
  ui.run.disabled = true;
  ui.output.hidden = true;
  ui.copy.hidden = true;
  setStatus('Running…');
  try {
    const r = await api().run(current.slug, ui.input.value.slice(0, MAX_INPUT));
    if (!r.ok) {
      setStatus(`The run failed: ${r.error ?? 'unknown error'}. You were not charged.`, 'error');
      return;
    }
    ui.output.textContent = r.output ?? '';
    ui.output.hidden = false;
    ui.copy.hidden = false;
    const cost = r.trial
      ? `free try (${String(r.trialsLeft)} left)`
      : r.chargedUsd === '0'
        ? 'free'
        : `$${r.chargedUsd}`;
    setStatus(`Done in ${String(r.ms)} ms · ${cost} · credit $${r.balanceUsd}`, 'ok');
    void refreshAccount();
  } catch (err) {
    setStatus(message(err), 'error');
  } finally {
    ui.run.disabled = false;
  }
}

async function togglePin(): Promise<void> {
  if (!current || !settings.token) {
    setStatus('Connect first to pin skills.', 'error');
    return;
  }
  const next = !pinned.has(current.slug);
  try {
    await api().pin(current.slug, next);
    if (next) pinned.add(current.slug);
    else pinned.delete(current.slug);
    ui.pin.textContent = next ? 'Unpin' : 'Pin';
    setStatus(
      next ? 'Pinned: it shows with a star here and in Claude’s my_skills.' : 'Unpinned.',
      'ok',
    );
  } catch (err) {
    setStatus(message(err), 'error');
  }
}

// ------------------------------------------------------------------ wiring

async function main(): Promise<void> {
  settings = await loadSettings();
  ui.apiUrl.value = settings.apiUrl;
  // The store build may reach api.privex.world only, so there is nothing to set.
  ui.settingsForm.hidden = !chrome.runtime.getManifest().optional_host_permissions;
  ui.connect.addEventListener('click', () => void connect());
  ui.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void search();
  });
  ui.back.addEventListener('click', showList);
  ui.useSelection.addEventListener('click', () => void fill(true));
  ui.usePage.addEventListener('click', () => void fill(false));
  ui.run.addEventListener('click', () => void run());
  ui.pin.addEventListener('click', () => void togglePin());
  ui.copy.addEventListener('click', () => {
    void navigator.clipboard.writeText(ui.output.textContent);
  });
  ui.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    let url: URL;
    try {
      url = new URL(ui.apiUrl.value);
    } catch {
      return;
    }
    void saveApiUrl(url.origin).then(async () => {
      settings = await loadSettings();
      await refreshAccount();
      await search();
    });
  });

  await refreshAccount();
  await search();
  const pending = await takePendingText();
  if (pending) {
    ui.q.focus();
    ui.listNote.textContent = 'Pick a skill to run on the text you selected.';
    ui.input.value = pending;
  }
}

void main();
