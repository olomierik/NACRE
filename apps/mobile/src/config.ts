/**
 * Build-time settings (Expo inlines EXPO_PUBLIC_* variables). The API URL is public; the
 * app holds no secrets of Nacre's.
 */
function apiUrl(): string {
  // Expo replaces this exact expression at build time.
  const raw: unknown = process.env.EXPO_PUBLIC_API_URL;
  if (typeof raw !== 'string' || !raw)
    throw new Error('EXPO_PUBLIC_API_URL is not set (see apps/mobile/.env.example).');
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('EXPO_PUBLIC_API_URL must be an http(s) URL.');
  }
  return raw.replace(/\/+$/, '');
}

export const config = { apiUrl: apiUrl() };
