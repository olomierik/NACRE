/**
 * Scrubbing for anything that leaves the process for an error/trace backend (CLAUDE.md
 * rules 2, 7, 10): API keys, provider keys, Stripe secrets, bearer tokens and JWTs are
 * replaced, and request payloads (which carry prompts) are dropped entirely.
 */
const PATTERNS: RegExp[] = [
  /nk_(?:live|test)_[A-Za-z0-9_-]+/g, // Erica CFO Labs API keys
  /\bsk-[A-Za-z0-9_-]{8,}/g, // OpenAI / Anthropic / OpenRouter style keys
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]+/g, // Stripe keys
  /\bwhsec_[A-Za-z0-9]+/g, // Stripe webhook secrets
  /\bAIza[0-9A-Za-z_-]{20,}/g, // Google API keys
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, // Authorization header values
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, // JWTs (Supabase sessions)
];
const REDACTED = '[redacted]';
/** Keys whose values are never sent, whatever they contain. */
const SENSITIVE_KEYS =
  /^(authorization|cookie|set-cookie|x-api-key|x-goog-api-key|api_?key|apikey|password|secret|token|access_token|refresh_token|messages|prompt|content|body|data)$/i;

export function scrubString(s: string): string {
  return PATTERNS.reduce((acc, re) => acc.replace(re, REDACTED), s);
}

/** Deep-copy `value` with secrets replaced and sensitive fields removed. */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED;
  if (typeof value === 'string') return scrubString(value);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.test(k) ? REDACTED : scrubValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Minimal shape of the error events we send (compatible with Sentry's ErrorEvent). */
export interface ScrubbableEvent {
  request?: unknown;
  user?: unknown;
  breadcrumbs?: unknown;
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  message?: string;
  exception?: { values?: { value?: string; stacktrace?: { frames?: { vars?: unknown }[] } }[] };
}

export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  // Never send request details (headers, cookies, query, body) or user identity.
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  if (event.message) event.message = scrubString(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubString(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  if (event.extra) event.extra = scrubValue(event.extra) as Record<string, unknown>;
  if (event.contexts) event.contexts = scrubValue(event.contexts) as Record<string, unknown>;
  return event;
}
