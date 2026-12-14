import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Applies migrations to the test database once before the suite. */
export default function setup(): void {
  const url =
    process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/aetherpay_test';
  process.env.TEST_DATABASE_URL = url;
  const dbDir = fileURLToPath(new URL('../../../packages/db', import.meta.url));
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: dbDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
    shell: process.platform === 'win32', // npx is a .cmd file there
  });
}
