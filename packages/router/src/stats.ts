/** Exponentially weighted moving average; first sample seeds the average. */
export function ewma(prev: number | null, sample: number, alpha = 0.2): number {
  return prev === null ? sample : alpha * sample + (1 - alpha) * prev;
}
