# Native schedule Agent identity results

2026-11-29: PASS. This is real Loop HTTP → schedule reservation/execution → TiDB canonical state, without an LLM or DSH host.

The final fixture `TestNativeScheduleAgentAuthorExternalTiDB` passed all 11 subcases, then passed with `-race`. Original schedule management, persistence, reservation/recovery and delivery suites also passed with `-race`. Full structured results: [native-schedule-actor-results.json](native-schedule-actor-results.json).

- Agent create stores the Agent principal and historical creator; Human owner remains the management authority.
- Channel message + started reply thread commit with Agent author and Agent thread subscription. Replayed effects produce one canonical message.
- Exact owner DM and Task discussion preserve Agent authorship and schedule source/run link.
- Explicit mentions preserve durable recipients and started-thread routing; the sender is not routed its own message.
- Demotion, owner/Agent/Machine revocation and owner transfer fail terminally with zero messages for the run idempotency key.
- Agent editing a Human definition changes the future principal while preserving historical creator; an explicit Human edit can switch future authorship back.
- Renaming/reusing a target slug cannot redirect a frozen occurrence to another scope.

Only the pre-existing isolated TiDB at `127.0.0.1:14329` was used, serially under `runtime/tidb-tests.lock`; each fixture used its own schema. Both native memory readbacks were 4294967296 bytes. No daily database or running acceptance service was restarted.

Evidence in the acceptance bundle: `evidence/native-schedule-actor-r5.jsonl`, `evidence/native-schedule-actor-race.jsonl`, `evidence/native-schedule-regression.jsonl`. Earlier r1–r4 failures remain recorded: replay adapter validation was a real bug; subsequent assertion/fixture corrections did not broaden permissions. The explicit-mention fixture now joins its worker via the native membership service before routing.

The native reply-thread materializer leaves its optional creator column empty for both actor types. We verified the canonical root message author and Agent subscription, and do not claim that column was changed. Owner-inaccessible Agent-only DMs remain subject to native schedule authorization. Final real-model execution is a separate acceptance report.
