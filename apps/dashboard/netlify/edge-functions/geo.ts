/**
 * Netlify Edge Function: records the visitor's country (context.geo.country.code, see
 * https://docs.netlify.com/build/edge-functions/api/) in a first-party cookie, so the app can
 * keep Robinhood stock tokens (not offered to US persons) out of LIVE trading for US visitors.
 */
interface GeoContext {
  geo?: { country?: { code?: string } };
  next: () => Promise<Response>;
}

export default async function geo(_request: Request, context: GeoContext): Promise<Response> {
  const response = await context.next();
  const code = context.geo?.country?.code;
  if (code && /^[A-Z]{2}$/.test(code)) {
    response.headers.append(
      'set-cookie',
      `ap_cc=${code}; Path=/; Max-Age=86400; SameSite=Lax; Secure; HttpOnly`,
    );
  }
  return response;
}

export const config = {
  path: '/*',
  excludedPath: ['/_next/static/*', '/_next/image*'],
  // If this ever throws, serve the page anyway ('fail' would take the whole site down).
  onError: 'bypass',
};
