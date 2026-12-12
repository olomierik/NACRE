import 'server-only';
import { cookies } from 'next/headers';

/**
 * The visitor's country (ISO 3166 alpha-2) as seen by Netlify's edge: the edge function in
 * netlify/edge-functions/geo.ts copies context.geo.country.code into the `ap_cc` cookie
 * (https://docs.netlify.com/build/edge-functions/api/). Null when unknown (e.g. local dev).
 * Best effort only (VPNs exist), so LIVE stock trading also needs the user's own statement.
 */
export async function visitorCountry(): Promise<string | null> {
  const code = ((await cookies()).get('ap_cc')?.value ?? '').toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}
