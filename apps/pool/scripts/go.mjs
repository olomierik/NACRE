#!/usr/bin/env node
// Runs a Go command for the pool. Locally, a missing Go toolchain skips with a warning so
// `pnpm test` still works on machines without Go; in CI (CI=true) it fails.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const task = process.argv[2];
const say = (line) => process.stderr.write(`${line}\n`);

const commands = {
  // gofmt prints files that need formatting; any output is a failure.
  lint: [
    ['gofmt', ['-l', '.']],
    ['go', ['vet', './...']],
  ],
  typecheck: [['go', ['build', './...']]],
  test: [['go', ['test', '-race', '-count=1', './...']]],
};

if (!commands[task]) {
  say(`usage: go.mjs ${Object.keys(commands).join('|')}`);
  process.exit(2);
}

const probe = spawnSync('go', ['version'], { cwd, encoding: 'utf8' });
if (probe.error || probe.status !== 0) {
  if (process.env.CI) {
    say('Go is required in CI (actions/setup-go).');
    process.exit(1);
  }
  say(`@nacre/pool: Go not installed, skipping "${task}".`);
  process.exit(0);
}

for (const [cmd, args] of commands[task]) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0) process.exit(r.status ?? 1);
  if (cmd === 'gofmt' && r.stdout.trim() !== '') {
    say('gofmt: the files above need formatting (gofmt -w .)');
    process.exit(1);
  }
}
