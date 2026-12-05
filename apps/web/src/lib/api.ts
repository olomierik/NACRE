import { apiErrorBodySchema } from '@nacre/shared';
import { publicEnv } from '@/env';
import { createClient } from '@/lib/supabase/client';

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

/** Turn a non-2xx response into an ApiError, using the OpenAI-shaped body when present. */
export async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // not JSON
  }
  const parsed = apiErrorBodySchema.safeParse(body);
  return parsed.success
    ? new ApiError(parsed.data.error.message, res.status, parsed.data.error.code)
    : new ApiError(`Request failed (${res.status})`, res.status, null);
}

/**
 * Call the Nacre dashboard API with the current Supabase access token. The token goes in
 * the Authorization header (no cookies), so cross-site requests can't ride on it.
 */
async function authorization(): Promise<string> {
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError('You are signed out.', 401, 'missing_session');
  return `Bearer ${token}`;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('authorization', await authorization());
  if (init.body !== undefined) headers.set('content-type', 'application/json');

  const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}${path}`, { ...init, headers });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}

/** GET a public API route: no session, so it works for visitors who are not signed in. */
export async function publicFetch<T>(path: string): Promise<T> {
  const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}${path}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}

/** POST JSON and return the raw (streaming) response; throws ApiError on non-2xx. */
export async function apiStream(
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  const res = await fetch(`${publicEnv.NEXT_PUBLIC_API_URL}${path}`, {
    method: 'POST',
    headers: { authorization: await authorization(), 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await toApiError(res);
  return res;
}
