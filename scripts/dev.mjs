#!/usr/bin/env node
// `pnpm dev`: start Postgres + Redis via docker compose (if Docker is available),
// then run every workspace's `dev` task through Turborepo.
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, copyFileSync } from 'node:fs';

const log = (msg) => process.stdout.write(`[dev] ${msg}\n`);

if (!existsSync('.env')) {
  copyFileSync('.env.example', '.env');
  log('created .env from .env.example');
}

const docker = spawnSync('docker', ['info'], { stdio: 'ignore' });
if (docker.status === 0) {
  log('starting postgres + redis (docker compose)…');
  const up = spawnSync('docker', ['compose', 'up', '-d', '--wait'], { stdio: 'inherit' });
  if (up.status !== 0) process.exit(up.status ?? 1);
} else {
  log('Docker not available — assuming Postgres and Redis are already running locally.');
}

const turbo = spawn('pnpm', ['exec', 'turbo', 'run', 'dev'], { stdio: 'inherit' });
const forward = (sig) => () => turbo.kill(sig);
process.on('SIGINT', forward('SIGINT'));
process.on('SIGTERM', forward('SIGTERM'));
turbo.on('exit', (code) => process.exit(code ?? 0));
