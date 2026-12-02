import { z } from 'zod';

// Public (browser-visible) config only. NEXT_PUBLIC_* values are inlined at build time,
// so each must be referenced explicitly. Never put secrets here.
const publicEnvSchema = z.object({
  NEXT_PUBLIC_API_URL: z.url(),
});

export const publicEnv = publicEnvSchema.parse({
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
});
