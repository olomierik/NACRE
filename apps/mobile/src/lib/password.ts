/** Rules for the wallet password (the same as the web wallet's, apps/web/src/lib/password.ts). */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export function passwordProblem(password: string, repeat: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH)
    return `Use at least ${String(PASSWORD_MIN_LENGTH)} characters.`;
  if (password.length > PASSWORD_MAX_LENGTH)
    return `Use at most ${String(PASSWORD_MAX_LENGTH)} characters.`;
  if (new Set(password).size < 5) return 'Use a less repetitive password.';
  if (password !== repeat) return 'The passwords don’t match.';
  return null;
}

/** Three distinct word positions to confirm, from the secure random generator. */
export function pickWordsToConfirm(
  count: number,
  random: (bytes: Uint32Array<ArrayBuffer>) => unknown = (b) => crypto.getRandomValues(b),
): number[] {
  const picked = new Set<number>();
  const buf = new Uint32Array(1);
  while (picked.size < Math.min(3, count)) {
    random(buf);
    picked.add((buf[0] ?? 0) % count);
  }
  return [...picked].sort((a, b) => a - b);
}
