/**
 * Drop `undefined` values (from Zod `.partial()` bodies) so the result satisfies
 * `exactOptionalPropertyTypes` when passed to Prisma: absent means "leave unchanged".
 */
export function definedOnly<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}
