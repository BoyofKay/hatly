# Load test kit (local only)

Measures how many people the backend can serve at once. Runs against a **local** copy with test data, never against QA or Production.

1. Seed a fresh test world (1,200 customers with addresses, 40 stores × 15 items, 10 drivers, 5 Ops staff):
   `npx jest --config test/perf/jest-load-seed.json` → writes `/tmp/hatly-load-fixtures.json`.
2. Build and start one or more local copies of the server (`NODE_ENV=development`, `TRUST_PROXY=1`, local Postgres/Redis), e.g. on ports 3900, 3901.
3. Ramp the load:
   `node test/perf/load-run.mjs --base http://localhost:3900,http://localhost:3901 --stages 500,1000,1500,2000,3000 --stage-seconds 120 --server-pid <pid1>,<pid2> --out report.json`

Each simulated customer browses and ~10% place a cash order and follow it; stores accept and prepare; drivers deliver with a photo proof; Ops staff refresh their screens.
The run stops when the slowest 5% of requests exceed 3 s or errors exceed 5% (`--stop-p95`, `--stop-errors`). Results per stage: response times (p50/p95/p99), errors, orders placed/delivered, server CPU and memory.

Results of 2026-12-08 are in HATLY_MASTER_PROJECT_HANDOFF.md / the owner report.
