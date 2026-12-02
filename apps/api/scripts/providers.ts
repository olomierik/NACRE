/**
 * Provider admin CLI until the admin console exists (M6). Every change is audit-logged.
 *
 *   pnpm providers list
 *   pnpm providers set-key <slug>        # reads the key from stdin; never echoed or logged
 *   pnpm providers clear-key <slug>
 *   pnpm providers resale <slug> on|off  # founder decision after reviewing provider terms
 *   pnpm providers status <slug> active|paused|suspended
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encryptSecret, last4, platformKeyContext } from '../src/lib/crypto/envelope.js';
import { createDb, type Db } from '../src/lib/db.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const out = (s: string) => process.stdout.write(`${s}\n`);

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) out('Paste the API key, then press Enter and Ctrl-D:');
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function audit(
  db: Db,
  action: string,
  target: string,
  meta: Record<string, string | boolean>,
) {
  await db.auditLog.create({ data: { action, target, meta, ip: 'cli' } });
}

async function main(db: Db, [cmd, slug, arg]: string[]): Promise<void> {
  if (cmd === 'list' || !cmd) {
    const rows = await db.provider.findMany({
      orderBy: { slug: 'asc' },
      include: { _count: { select: { routes: true } } },
    });
    for (const p of rows) {
      out(
        `${p.slug.padEnd(14)} ${p.status.padEnd(9)} resale=${p.resaleAllowed ? 'on ' : 'off'} key=${
          p.platformKeyLast4 ? `…${p.platformKeyLast4}` : 'none '
        } routes=${p._count.routes} ${p.baseUrl}`,
      );
    }
    return;
  }
  if (!slug) throw new Error('Missing provider slug');
  const provider = await db.provider.findUnique({ where: { slug } });
  if (!provider) throw new Error(`Unknown provider: ${slug}`);

  switch (cmd) {
    case 'set-key': {
      const b64 = process.env.NACRE_MASTER_KEY;
      if (!b64) throw new Error('NACRE_MASTER_KEY is not set');
      const master = Buffer.from(b64, 'base64');
      const key = await readStdin();
      if (key.length < 8) throw new Error('That does not look like an API key');
      const enc = encryptSecret(key, master, platformKeyContext(provider.id));
      await db.provider.update({
        where: { id: provider.id },
        data: {
          platformKeyCiphertext: new Uint8Array(enc.ciphertext),
          platformKeyWrappedKey: new Uint8Array(enc.wrappedDataKey),
          platformKeyLast4: last4(key),
        },
      });
      await audit(db, 'provider.set_platform_key', provider.id, { slug, last4: last4(key) });
      out(`Saved platform key for ${slug} (…${last4(key)}).`);
      return;
    }
    case 'clear-key': {
      await db.provider.update({
        where: { id: provider.id },
        data: { platformKeyCiphertext: null, platformKeyWrappedKey: null, platformKeyLast4: null },
      });
      await audit(db, 'provider.clear_platform_key', provider.id, { slug });
      out(`Cleared platform key for ${slug}.`);
      return;
    }
    case 'resale': {
      if (arg !== 'on' && arg !== 'off') throw new Error('Usage: resale <slug> on|off');
      await db.provider.update({
        where: { id: provider.id },
        data: { resaleAllowed: arg === 'on' },
      });
      await audit(db, 'provider.set_resale', provider.id, { slug, resaleAllowed: arg === 'on' });
      out(`Resale for ${slug}: ${arg}.`);
      return;
    }
    case 'status': {
      if (arg !== 'active' && arg !== 'paused' && arg !== 'suspended') {
        throw new Error('Usage: status <slug> active|paused|suspended');
      }
      await db.provider.update({ where: { id: provider.id }, data: { status: arg } });
      await audit(db, 'provider.set_status', provider.id, { slug, status: arg });
      out(`Status for ${slug}: ${arg}.`);
      return;
    }
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const db = createDb(url);
try {
  await main(db, process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
