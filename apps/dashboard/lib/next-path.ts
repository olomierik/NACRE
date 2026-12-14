/** A same-site path to return to after connecting, or null (blocks //host and schemes). */
export function safeNext(next: unknown): string | null {
  if (typeof next !== 'string' || next.length > 2048) return null;
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  if (next.startsWith('/signin') || next.startsWith('/api/')) return null;
  return next;
}
