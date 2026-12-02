const SUPABASE_PREFIX = 'data:image/svg+xml;utf-8,';

/**
 * supabase-js prepends `data:image/svg+xml;utf-8,` to the raw SVG from Supabase Auth
 * without URL-encoding it (auth-js GoTrueClient mfa.enroll), so a `#` in the SVG would end
 * the data URL early. Re-encode it into a well-formed data URL.
 */
export function toSafeSvgDataUrl(qrCode: string): string {
  const svg = qrCode.startsWith(SUPABASE_PREFIX) ? qrCode.slice(SUPABASE_PREFIX.length) : qrCode;
  if (!svg.trimStart().startsWith('<svg')) return qrCode;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
