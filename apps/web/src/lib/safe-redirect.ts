/**
 * Only allow same-site relative paths as post-login/confirm redirect targets, to prevent
 * open redirects (e.g. `?next=https://evil.example` or `//evil.example`).
 */
export function safeNextPath(next: string | null | undefined, fallback = '/dashboard'): string {
  if (!next) return fallback;
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
  if (/[\r\n\t]/.test(next)) return fallback;
  return next;
}
