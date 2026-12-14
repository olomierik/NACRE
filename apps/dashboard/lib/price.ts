/** A price per run as people write it: "0.2" → "$0.20", "0.005" → "$0.005", "0" → "Free". */
export function priceText(usd: string): string {
  if (usd === '0') return 'Free';
  const [whole = '0', cents = ''] = usd.split('.');
  return `$${whole}.${cents.padEnd(2, '0')}`;
}
