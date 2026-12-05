import { defineConfig } from 'vitest/config';

// Unit tests cover the platform-independent logic in src/lib (storage, biometric key,
// locking, runtime checks). Screens are checked with `pnpm bundle:check` and on devices.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/lib/**/*.ts'],
      exclude: ['src/lib/**/*.test.ts', 'src/lib/**/*.test-util.ts'],
      thresholds: { lines: 95, functions: 95, branches: 90, statements: 95 },
    },
  },
});
