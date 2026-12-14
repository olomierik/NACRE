/** Settings and the sign-in token, in chrome.storage.local (never synced). */

export const DEFAULT_API_URL = 'https://api.privex.world';

export interface Settings {
  apiUrl: string;
  token: string | null;
}

export async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(['apiUrl', 'token']);
  return {
    apiUrl: typeof r.apiUrl === 'string' && r.apiUrl ? r.apiUrl : DEFAULT_API_URL,
    token: typeof r.token === 'string' && r.token ? r.token : null,
  };
}

export async function saveToken(token: string | null): Promise<void> {
  if (token) await chrome.storage.local.set({ token });
  else await chrome.storage.local.remove('token');
}

export async function saveApiUrl(apiUrl: string): Promise<void> {
  await chrome.storage.local.set({ apiUrl: apiUrl.replace(/\/+$/, '') });
  await chrome.storage.local.remove('token');
}

export async function loadClientId(key: string): Promise<string | null> {
  const r = await chrome.storage.local.get('clients');
  const clients = (r.clients ?? {}) as Record<string, string>;
  return clients[key] ?? null;
}

export async function saveClientId(key: string, id: string): Promise<void> {
  const r = await chrome.storage.local.get('clients');
  const clients = (r.clients ?? {}) as Record<string, string>;
  await chrome.storage.local.set({ clients: { ...clients, [key]: id } });
}

/** Text handed over from the context menu, picked up by the side panel. */
export async function takePendingText(): Promise<string | null> {
  const r = await chrome.storage.session.get('pendingText');
  if (typeof r.pendingText !== 'string') return null;
  await chrome.storage.session.remove('pendingText');
  return r.pendingText;
}
