# Native capability acceptance through real DSH tools

`plugins/loop-dsh/scripts/native-capabilities-acceptance.mjs` adds three independent journeys to the historical business runner. It uses the real DSH public session API and real model, then verifies native server effects. It does not replace the historical scenario matrix or permission regression suites.

The runner accepts only an explicit isolated root, a matching native Super Agent configuration, and the expected numeric loopback Loop service. It reads the current Desktop launch URL each turn. No credential, private fixture or expected Knowledge answer is placed in the model's working directory or prompt. The model is explicitly selected as `deepseek-official / deepseek-v4-pro`.

```bash
export DSH_CAPABILITIES_ROOT=/absolute/isolated-final-root
export DSH_CAPABILITIES_LOOP_PORT=33429
export DSH_CAPABILITIES_PROVIDER_LOG="$DSH_CAPABILITIES_ROOT/logs/server-v4.log"
node plugins/loop-dsh/scripts/native-capabilities-acceptance.mjs --list
node plugins/loop-dsh/scripts/native-capabilities-acceptance.mjs --prepare
node plugins/loop-dsh/scripts/native-capabilities-acceptance.mjs --run
```

Preparation uses TestHub fixture routes to create a fresh source file, Drive, and authorized App Extension. If preparation is interrupted, `--prepare --resume-prepare` retains completed resources and resumes missing steps. A completed fixture must be reused with `--run`; the runner does not delete prior data. `DSH_CAPABILITIES_CASES=knowledge,drive,extension` can select a subset.

| Journey | Required evidence |
| --- | --- |
| Knowledge Worker | Model calls `kb list` and `kb ask`, observes a pending receipt and polls the same request. The Worker answer contains a random fact known only to the remote source and private verification fixture. The recorded Agent result is checked against read-only canonical rows in the explicitly isolated test database and the exact cited source version/lines; the retained excerpt must contain that fact. Human replay must return 404 for this Agent-bound session. The verifier reads only the task server receipt's database names on numeric loopback port 14329; it exposes no SQL or credentials to the model. A successful real provider log entry must match the canonical attempt ID. Direct `kb read/search/download` answers do not satisfy this case. |
| Drive | A model tool dry-run leaves canonical files unchanged. The model uploads an 8 MiB + 37 byte random binary file with `drive cp`, exceeding the native upload part size; a Human readback fetches the actual remote bytes. The model then downloads using `drive cp`. Native transfer receipts must report the full byte count; source, canonical remote body and downloaded bytes and SHA-256 must match exactly. Payload bytes stay in files instead of the retired base64 chunk API. This proves multipart upload and native streaming download, not interrupted-transfer resume. Local fabrication is rejected by the tool audit. |
| App Extension | The model requests the installed dynamic action's actual input schema and invokes it through `loop_exec`. The real TLS provider hit count increases; a new canonical audit ID records successful execution by the authenticated Agent, with request hash. A model statement or cached result is insufficient. |

Every run creates a private report under `<root>/evidence/native-capabilities-*/`, with correlated DSH turn reports, tool audit, and canonical verification files. Each case distinguishes `passed`, `failed` and `not-run`; constructing the runner or fixtures is not a model pass. Failed and partial runs are retained.

To verify recovery of an already accepted Knowledge request after a server fix, use `DSH_CAPABILITIES_CASES=knowledge` and set `DSH_CAPABILITIES_RESUME_KNOWLEDGE_REPORT` to its failed report. The runner requires a recorded successful pending receipt and reuses the same DSH session, question, request ID and fixture. It writes a new report referencing the original; it never substitutes a new request for a failed poll. Point `DSH_CAPABILITIES_PROVIDER_LOG` at the retained log containing that original attempt's real provider calls. Schema-help calls are reads and do not count as Drive mutations.

The Knowledge Worker uses the E2E server's explicit real-provider transport. This exercises production request/history/tool serialization and the native Worker lifecycle, but does not certify production MaaS billing. Coordinate model windows with GUI and source-session acceptance; avoid concurrent mutation of their identities or service lifecycle.

A completed recorded turn can be reverified without another model invocation. Use `--verify-recorded-knowledge`, set `DSH_CAPABILITIES_RECORDED_REPORT` to its report, and keep `DSH_CAPABILITIES_RESUME_KNOWLEDGE_REPORT` pointing to the original pending receipt. The verifier checks turn file hashes, authorized tool calls, the original session/turn/attempt IDs, the durable answer, source version and provider logs. It writes a separate report with `newModelInvocations: 0`; the failed original reports remain unchanged. This mode requires the local `mysql` CLI and the task-owned databases, and never broadens Human QA access.
