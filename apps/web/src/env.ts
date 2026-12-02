import { z } from 'zod';

// Public (browser-visible) config only. NEXT_PUBLIC_* values are inlined at build time,
// so each must be referenced explicitly. Never put secrets here: the Supabase
// publishable key is designed to be public (access is enforced by Auth + our API).
const publicEnvSchema = z.object({
  NEXT_PUBLIC_API_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  /** Public status page (e.g. a hosted uptime page). Links are hidden until it is set. */
  NEXT_PUBLIC_STATUS_URL: z.url().optional(),
});

export const publicEnv = publicEnvSchema.parse({
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  NEXT_PUBLIC_STATUS_URL: process.env.NEXT_PUBLIC_STATUS_URL || undefined,
});
