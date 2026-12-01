# Retained HTTP Scenario Run — 2026-11-29

The 16 historical HTTP scenarios that still exist in Loop's current source passed: **16 pass, 0 fail, 0 skip**, in 259 seconds. This is service HTTP coverage using the embedded E2E server and synthetic identities. It does not exercise the DSH host, daemon attachment, a real model, Web, or Desktop.

| Package | Selected top-level tests | Passed |
| --- | ---: | ---: |
| `e2e/scenarios/channel` | 5 | 5 |
| `e2e/scenarios/messaging` | 5 | 5 |
| `e2e/scenarios/collaboration` | 6 | 6 |

Exact names, durations, command, Loop commit, binary digest and case IDs are recorded in [the JSON report](results/retained-http-20261129.json). The [migration catalog](daemon-runtime-cases.json) marks only these HTTP entries passed and explicitly records `realDsh=false` and `realModel=false`; the other business/runtime/GUI cases retain their independent status.

## Isolation and Evidence

- Reused this acceptance run's existing TiDB unistore at `127.0.0.1:14329`, PID `5276`.
- Read back `@@GLOBAL.tidb_server_memory_limit` and `information_schema.memory_usage.MEMORY_LIMIT`: both were `4294967296` before and after testing.
- Verified the real `cmd/loop-e2e-server/main.go` startup branch: `LOOP_E2E_TIDB_ADMIN_DSN` creates a new schema for each server and skips starting a database process. Resource storage gets its own schema too.
- Removed inherited `LOOP_*` settings before execution. Explicitly used embedded profile, the selected E2E server binary, and the local admin DSN with `multiStatements=true&charset=utf8mb4&parseTime=true&loc=UTC`. No existing acceptance database or remote service URL was selected.
- Ran packages and tests serially (`-p 1 -parallel 1`). The successful run left the schema set unchanged after fixture cleanup. The binary digest was unchanged during execution.
- Raw evidence is under `/Users/flow/Documents/Codex/2026-11-29/dsh-daemon-acceptance/evidence/retained-http-20261129-r2`: `go-test.jsonl`, stderr, before/during/after database snapshots, listener identity, process metadata, and `report.json`. The reproducible driver is `evidence/run-retained-http.py`.

## Preserved Initial Failure

The initial attempt omitted the MySQL client's `multiStatements=true` option. Migration 533 therefore failed before server readiness; no business assertions ran. That attempt was stopped after 5 reported fixture failures, with 11 tests not run. Adding the client option resolved startup without changing a TiDB global setting.

The initial attempt's JSON/logs remain in `evidence/retained-http-20261129`. Six incomplete schemas created by that attempt remain preserved for the run owner to clean up; none existed before it:

```text
loop_e2e_1795925926883922000
loop_e2e_1795925935104323000
loop_e2e_1795925949539891000
loop_e2e_1795925959217662000
loop_e2e_1795925968490437000
loop_e2e_1795925978587810000
```

No pre-existing schema was removed and the GUI acceptance server/database was left in place.
