#!/usr/bin/env bash
# Runs the M6 load test locally: mock upstream + production build of the API against a
# throwaway `nacre_load` database, then k6. Requires Postgres and Redis (docker compose up),
# k6 on PATH (or K6=/path/to/k6), and NACRE_MASTER_KEY in the environment or .env.
#
#   bash loadtest/run.sh            # 50 req/s, 60 s per phase
#   RATE=100 DURATION=30s bash loadtest/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f .env ]] && set -a && . ./.env && set +a

K6="${K6:-k6}"
PG="${PG_URL:-postgresql://nacre:nacre@localhost:5432}"
DB="$PG/nacre_load"
OUT="${OUT:-loadtest/results}"
mkdir -p "$OUT"

psql -q "$PG/postgres" -c 'DROP DATABASE IF EXISTS nacre_load' -c 'CREATE DATABASE nacre_load'
(cd apps/api && DATABASE_URL="$DB" DIRECT_URL="$DB" pnpm exec prisma migrate deploy >/dev/null)
pnpm --filter @nacre/api build >/dev/null

node loadtest/mock-upstream.mjs & MOCK=$!
API_ENV=(NODE_ENV=production LOG_LEVEL=warn DATABASE_URL="$DB" API_PORT=4100 REDIS_URL="${REDIS_URL:-redis://localhost:6379}/3"
  RATE_LIMIT_RPM_PER_KEY=1000000 RATE_LIMIT_RPM_PER_ACCOUNT=1000000)
env "${API_ENV[@]}" node apps/api/dist/server.js & API=$!
trap 'kill $MOCK $API 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do curl -sf localhost:4100/health/ready >/dev/null && break; sleep 1; done
KEY=$(cd apps/api && DATABASE_URL="$DB" UPSTREAM_URL=http://127.0.0.1:18080 pnpm exec tsx scripts/loadtest-seed.ts)

"$K6" run --quiet \
  -e RATE="${RATE:-50}" -e DURATION="${DURATION:-60s}" \
  -e UPSTREAM_URL=http://127.0.0.1:18080 -e GATEWAY_URL=http://127.0.0.1:4100 \
  -e NACRE_API_KEY="$KEY" -e SUMMARY_FILE="$OUT/summary.json" \
  loadtest/stream.k6.js

# The gateway must account for every request it served.
echo "usage events recorded (incl. 50 warm-up): $(psql -qtA "$DB" -c "select count(*) from usage_events where status = 'success'")"
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const ok = r.overheadMs.p95Total < 50 && r.overheadMs.p95Ttfb < 50 && r.checks.gateway > 0.99;
console.log(ok ? "PASS: p95 overhead under 50 ms" : "FAIL: overhead or error budget exceeded");
process.exit(ok ? 0 : 1);
' "$OUT/summary.json"
