import { createBrowserClient } from '@supabase/ssr';
import { publicEnv } from '@/env';

// Source: supabase/supabase examples/auth/nextjs/lib/supabase/client.ts
// createBrowserClient is a singleton under the hood.
export function createClient() {
  return createBrowserClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
