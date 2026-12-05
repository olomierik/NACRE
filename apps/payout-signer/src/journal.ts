import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The signer's own record of what it signed, on its local disk. It makes retries exact (a
 * batch is only ever paid with the one transaction first signed for it) and feeds the daily
 * cap, independently of the API. Holds only public data: txids and signed transactions.
 */
export interface JournalEntry {
  batchId: string;
  txid: string;
  rawTxHex: string;
  feeGrains: string;
  totalGrains: string;
  signedAt: string;
}

export interface Journal {
  get(batchId: string): JournalEntry | undefined;
  add(entry: JournalEntry): void;
  /** Grains signed since `since`. */
  signedSince(since: Date): bigint;
}

interface JournalFile {
  v: 1;
  entries: JournalEntry[];
}

export function openJournal(dir: string): Journal {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'journal.json');
  let file: JournalFile;
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as JournalFile;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    file = { v: 1, entries: [] };
  }
  const save = () => {
    // Write-then-rename so a crash never leaves a half-written journal.
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  };
  return {
    get: (batchId) => file.entries.find((e) => e.batchId === batchId),
    add(entry) {
      if (file.entries.some((e) => e.batchId === entry.batchId)) {
        throw new Error(`batch ${entry.batchId} is already in the journal`);
      }
      file.entries.push(entry);
      save();
    },
    signedSince(since) {
      return file.entries
        .filter((e) => new Date(e.signedAt).getTime() > since.getTime())
        .reduce((s, e) => s + BigInt(e.totalGrains), 0n);
    },
  };
}
