export interface ActionState {
  error?: string;
  ok?: string;
  /** A secret shown exactly once (API key, webhook signing secret). */
  secret?: string;
}

export function fail(err: unknown): ActionState {
  if (err instanceof Error) {
    // Next.js control-flow errors (redirect / notFound) must propagate.
    const digest = (err as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_')) throw err;
    return { error: err.message };
  }
  return { error: 'Something went wrong' };
}

export function str(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
}
