# Backups & restore runbook

Nacre's data lives in the Supabase Postgres project: our tables in schema `public` (accounts,
API keys, ledger, usage, catalogue, encrypted provider keys) and Supabase Auth's own schema.
Redis holds only caches and reservations, which rebuild themselves from Postgres; it needs no
backup.

Source for Supabase behaviour: `apps/docs/content/guides/platform/backups.mdx` in
[supabase/supabase](https://github.com/supabase/supabase) (read 2026-12-02).

## 1. Managed backups (Supabase)

- **Daily backups** on Pro (last 7 days), Team (14) and Enterprise (30) plans. Free projects
  get none, so **production must run on a paid plan.**
- **Point-in-Time Recovery (PITR)**, a paid add-on: restore to any second within the retention
  window; worst-case data loss (RPO) about 2 minutes. Turning PITR on replaces daily backups.
  **Recommended for production**: the ledger is money.
- Restores happen in the Dashboard (**Database → Backups**) or the Management API. The project
  is **offline during a restore**, and a restore **replaces** the current database; to keep
  current data, restore into a new project instead (Supabase "Duplicate project").
- Deleting a Supabase project deletes its backups permanently.

## 2. Our own off-site dumps

Supabase recommends keeping your own logical backups too. `pnpm db:backup` writes a
compressed `pg_dump` of schema `public` and checks the archive contains the ledger:

```bash
DIRECT_URL='postgresql://…:5432/postgres' pnpm db:backup ./backups
```

- Use the **direct / session** connection (port 5432), not the transaction pooler.
- Run it daily from a scheduled job (e.g. CI cron) and copy the file to storage in a
  **different provider/account** from Supabase, encrypted at rest with restricted access. The
  dump contains customer data and the ciphertext of provider keys (useless without
  `NACRE_MASTER_KEY`, which must **never** be stored alongside it).
- Back up `NACRE_MASTER_KEY` separately (a password manager / secrets vault with at least two
  owners). Without it, saved provider keys and platform keys cannot be decrypted after a
  restore; customers would have to re-enter their keys.
- Supabase Auth users are covered by Supabase's managed backups, not by this dump.

## 3. Restore drill (do this quarterly)

```bash
createdb nacre_restore_drill
pg_restore --dbname=postgresql://…/nacre_restore_drill --no-owner --no-privileges backups/nacre-….dump
```

`schema "public" already exists` is expected and harmless. Then check:

1. `select count(*), sum(amount_micros) from ledger_entries;` matches the source at dump time.
2. `select count(*) from _prisma_migrations;` matches; `pnpm db:deploy` against the restored
   database reports no pending migrations.
3. The ledger is still append-only: `delete from ledger_entries where false;` succeeds, and
   deleting a real row fails with `ledger_entries is append-only`.

Last drill: **2026-12-02**, local Postgres 16. Ledger rows, balance, usage events and migration
count matched; the append-only trigger was intact after restore.

## 4. Incident checklist (restoring production)

1. Put the API in maintenance (scale to zero or block `/v1` at the edge) so no new ledger
   writes happen during the restore.
2. Restore with PITR to just before the incident (or the latest daily backup), preferably into
   a **new project** first; verify with the checks in §3.
3. Point `DATABASE_URL` / `DIRECT_URL` at the restored database if it is a new project, run
   `pnpm db:deploy`, restart the API.
4. Flush Redis (`FLUSHDB`): cached balances and API-key lookups rebuild from Postgres.
5. Reconcile Stripe: payments and webhooks after the restore point are not in the ledger.
   Re-send them from the Stripe Dashboard (Developers → Events → Resend); they are applied
   exactly once (idempotent by Stripe event and object id).
6. Record the incident and the restore point in `docs/DECISIONS.md` or the ops log.
