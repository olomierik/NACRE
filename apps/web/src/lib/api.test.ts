import { describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  publicEnv: {
    NEXT_PUBLIC_API_URL: 'http://api.test',
    NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'pk',
  },
}));
vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn() }));

const { toApiError } = await import('./api');

describe('toApiError', () => {
  it('uses the OpenAI-shaped error body', async () => {
    const res = new Response(
      JSON.stringify({
        error: {
          message: 'Two-factor verification required',
          type: 'permission_error',
          param: null,
          code: 'mfa_required',
        },
      }),
      { status: 403 },
    );
    const err = await toApiError(res);
    expect(err).toMatchObject({
      status: 403,
      code: 'mfa_required',
      message: 'Two-factor verification required',
    });
  });

  it('falls back for non-JSON bodies', async () => {
    const err = await toApiError(new Response('<html>', { status: 502 }));
    expect(err).toMatchObject({ status: 502, code: null, message: 'Request failed (502)' });
  });
});
