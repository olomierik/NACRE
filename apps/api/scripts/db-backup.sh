#!/usr/bin/env bash
# Off-site logical backup of Nacre's own tables (schema `public`), as Supabase recommends in
# addition to its managed backups (docs/BACKUPS.md). Writes a compressed custom-format dump
# that pg_restore can read.
#
#   DIRECT_URL=postgresql://... pnpm db:backup [output-dir]
#
# Needs pg_dump from the same or a newer major version than the server (Postgres 16+).
# Uses the direct/session connection, not the transaction pooler. The dump contains customer
# data and ciphertext of provider keys: store it encrypted and access-controlled.
set -euo pipefail

url="${DIRECT_URL:-${DATABASE_URL:-}}"
if [[ -z "$url" ]]; then
  echo "Set DIRECT_URL (preferred) or DATABASE_URL" >&2
  exit 1
fi

out_dir="${1:-./backups}"
mkdir -p "$out_dir"
file="$out_dir/nacre-$(date -u +%Y%m%dT%H%M%SZ).dump"

# --no-owner/--no-privileges: restorable into any database or project.
pg_dump --dbname="$url" --schema=public --format=custom --compress=9 \
  --no-owner --no-privileges --file="$file"

# Sanity check: the archive is readable and contains the ledger.
if ! pg_restore --list "$file" | grep -q 'TABLE public ledger_entries'; then
  echo "Backup written but ledger_entries is missing from it: $file" >&2
  exit 1
fi
echo "$file"
