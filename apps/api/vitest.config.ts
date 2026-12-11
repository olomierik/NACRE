import { defineConfig } from 'vitest/config';

// Integration tests share one Postgres database (TEST_DATABASE_URL), so files run one
// at a time.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
