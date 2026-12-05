# Load test

BUILD_PLAN M6 acceptance: **50 streaming requests/s, p95 overhead added by the gateway
< 50 ms.**

`run.sh` starts a deterministic mock upstream (`mock-upstream.mjs`: first token after
200 ms, then 20 chunks 10 ms apart), a production build of the API against a throwaway
`nacre_load` database, seeds a funded account (`apps/api/scripts/loadtest-seed.ts`), and runs `stream.k6.js`: the same
streaming request at a constant arrival rate, first **direct** to the mock, then **through
the gateway** (auth, rate limits, routing, credit reservation, metering, ledger write,
stream relay). Overhead = gateway − direct.

```bash
docker compose up -d          # Postgres + Redis
bash loadtest/run.sh          # needs k6 (https://grafana.com/docs/k6/) on PATH, or K6=/path/to/k6
RATE=100 DURATION=30s bash loadtest/run.sh
```

It exits non-zero if p95 overhead (total or first byte) is ≥ 50 ms or more than 1% of
gateway requests fail. It also prints how many usage events were recorded, which should equal
the number of gateway requests (every served request is metered).

## Results — 2026-12-02

One machine (4 vCPU, 15 GB) running k6, the mock, a single API process, Postgres 16 and
Redis together; k6 v1.8.3. Each run starts with an unmeasured 5 s warm-up through the gateway
(50 requests: JIT, connection pools, catalogue cache), as a server in service would be warm.

| Rate | Phase | p50 total | p95 total | p95 first byte | Checks |
| --- | --- | --- | --- | --- | --- |
| 50/s, 60 s | direct | 393.6 ms | 396.6 ms | 201.2 ms | 100% |
| 50/s, 60 s | gateway | 400.5 ms | 407.8 ms | 207.6 ms | 100% |
| | **overhead** | 6.9 ms | **11.2 ms** | **6.4 ms** | every request metered |
| 100/s, 30 s | direct | 392.4 ms | 396.5 ms | 201.1 ms | 100% |
| 100/s, 30 s | gateway | 400.7 ms | 409.0 ms | 208.3 ms | 100% |
| | overhead | 8.3 ms | 12.5 ms | 7.2 ms | every request metered |

**Pass at the 50/s target (11.2 ms p95), and at 2× the target (12.5 ms).** Without the
warm-up, a short run's p95 is dominated by the first seconds after boot (one cold 30 s run at
100/s measured 53 ms), so deploys should warm instances (health-check traffic or a canary)
before taking full load. Production should still run at least two API instances.
