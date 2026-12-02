/** Context window sizes: 1048576 → "1M", 1500000 → "1.5M", 400000 → "400K". */
export function formatContext(n: number): string {
  if (n >= 1_000_000) return `${String(Math.round(n / 100_000) / 10)}M`;
  return `${String(Math.round(n / 1000))}K`;
}
