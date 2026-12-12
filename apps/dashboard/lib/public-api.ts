import 'server-only';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.privex.world';

/** GET a public API route, cached by Next for `revalidate` seconds; null on any failure. */
export async function publicGet<T>(path: string, revalidate = 60): Promise<T | null> {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      signal: AbortSignal.timeout(8_000),
      next: { revalidate },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Micro-USD (integer string) as dollars for display. */
export function dollars(micros: string | bigint, digits = 2): string {
  const n = Number(BigInt(micros)) / 1e6;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}
