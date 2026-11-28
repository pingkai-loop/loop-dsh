# AGENTS.md

Cross-runtime entry point for coding agents working in `loop-dsh`. Durable architectural decisions and protocol contracts live in [`SPECS.md`](SPECS.md); read them before changing behavior.

## Read Before Editing

1. [`SPECS.md`](SPECS.md): top-level specification index.
2. [`specs/architecture/unified-machine-runtime.md`](specs/architecture/unified-machine-runtime.md): architectural decision comparing unified `Machine` + `loop daemon` + attached `deepseek-harness` `Runtime` + standard `Agent` against direct host-to-server protocols, plus ownership boundaries.
3. [`specs/architecture/daemon-runtime-protocol.md`](specs/architecture/daemon-runtime-protocol.md): exact wire contracts for `/api/v1/auth/oauth/*` and `/api/internal/runtimes/deepseek-harness/{attach,status,bindings,local-turns}`.
4. [`specs/product/README.md`](specs/product/README.md): user setup journey, configuration schema, CLI commands, and `synced` / `local_only` session modes.
5. [`docs/architecture.md`](docs/architecture.md): module ownership map (`plugins/loop-dsh/src/*`), `~/.loop/*` file layout, and verification workflow.
6. When changing cross-repo contracts, align with the primary `pingkai/loop` repository specs (`specs/architecture/host-attached-runtimes.md`, `specs/identity/external-oauth-bootstrap.md`, `specs/agent/deepseek-harness-runtime.md`, and `specs/daemon/daemon.md`).

## Architectural Decision Summary

`@pingkai/loop-dsh` is designed as a **thin local host-runtime bridge** behind `loop daemon` rather than a direct host-to-server Loop API client:
- Installing `@pingkai/loop-dsh` authenticates via OAuth 2.1 + S256 PKCE, provisions or reuses a single local `loop daemon` (`~/.loop/run/daemon.json` / `~/.loop/bin/loop`), joins the computer as a workspace `Machine` (`loop connect`), attaches DSH to `/api/internal/runtimes/deepseek-harness/attach`, and operates as a standard Loop `Agent` (including native `isSuperAgent`).
- `loop daemon` is the sole local owner of `servers.yaml` machine credentials, server WSS connectivity, `.daemon-state.json` delivery/recovery journals, `loop exec`, Loop MCP tools, and MaaS launch tokens, giving DSH sessions automatic parity with built-in Loop runtimes.

## Hard Stops

- **Never modify DeepSeek Harness host source**: all integration stays inside `@pingkai/loop-dsh` using public/Cordis plugin surfaces.
- **Pure JS/TS package only**: keep `@pingkai/loop-dsh` free of native C/C++ addons (`node-gyp` / FFI) so plugin installation works out of the box across macOS, Linux, and Windows.
- **Route all runtime operations through `loop daemon`**: OAuth tokens (`loop.machine.bootstrap`) are strictly for `/api/v1/auth/oauth/*` login and bootstrap. Never call Loop workspace, message, task, knowledge, or MCP APIs directly from this plugin.
- **Daemon-internal `/api/internal/runtimes/deepseek-harness/*` contract**: always authenticate to the numeric loopback `baseUrl` from `daemon.json` with `X-Loop-Control-Token` and **no** `Origin` header. Keep local daemon bridge endpoints under `/api/internal/runtimes/deepseek-harness/*` (never `/api/v1/*`).
- **Single-instance daemon & scrubbed child env**: always check and reuse a live daemon via `~/.loop/run/daemon.json` before spawning `loop daemon`, verify SHA-256 digests before installing downloaded headless CLI archives, and strip `LOOP_EXEC_*`, `LOOP_AGENT_*`, `LOOP_MCP_*`, and `LOOP_HARNESS_*` before spawning `loop daemon`, `loop connect`, or `loop upgrade`.
- **Preserve bidirectional echo fencing**: keep `source.kind = "loop-runtime"` on Loop-dispatched turns so `local-turn-sync.ts` never re-uploads them to `/local-turns`, and strictly honor `syncMode === "local_only"`.
- **Commits & PRs**: English commit messages and PR descriptions; never add `Co-Authored-By` or agent attribution trailers.

## Verify Before Submitting

```bash
npm run check
npm test
# When a compiled headless loop binary is available locally:
LOOP_HEADLESS_BIN=/tmp/loop-headless npm test
```
