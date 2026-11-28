# AGENTS.md

Cross-runtime entry point for coding agents working in `loop-dsh`. Durable architectural and protocol rules live in [`SPECS.md`](SPECS.md); read them before changing behavior.

## Read Before Editing

1. [`SPECS.md`](SPECS.md): top-level specification index.
2. [`specs/architecture/unified-machine-runtime.md`](specs/architecture/unified-machine-runtime.md): **why** external hosts unify onto `Machine` + `loop daemon` + attached `deepseek-harness` `Runtime` + standard `Agent` instead of standalone external agents.
3. [`specs/architecture/daemon-runtime-protocol.md`](specs/architecture/daemon-runtime-protocol.md): exact wire contracts for `/api/v1/auth/oauth/*` and `/api/internal/runtimes/deepseek-harness/{attach,status,bindings,local-turns}`.
4. [`specs/product/README.md`](specs/product/README.md): user setup journey, configuration schema, CLI commands, and `synced` / `local_only` session modes.
5. [`docs/architecture.md`](docs/architecture.md): module ownership map (`plugins/loop-dsh/src/*`), `~/.loop/*` file layout, and verification workflow.
6. When changing cross-repo contracts, align with the primary `pingkai/loop` repository specs (`specs/architecture/host-attached-runtimes.md`, `specs/identity/external-oauth-bootstrap.md`, `specs/agent/deepseek-harness-runtime.md`, and `specs/daemon/daemon.md`).

## Architectural Intent (Do Not Regress)

`@pingkai/loop-dsh` is intentionally a **thin local host-runtime bridge**, not a standalone Loop API client or external-agent framework:
- Installing the plugin authenticates via OAuth 2.1 + S256 PKCE, provisions or reuses a single local `loop daemon` (`~/.loop/run/daemon.json` / `~/.loop/bin/loop`), joins the computer as a workspace `Machine` (`loop connect`), attaches DSH to `/api/internal/runtimes/deepseek-harness/attach`, and operates as a standard Loop `Agent` (including native `isSuperAgent`).
- `loop daemon` is the sole local owner of `servers.yaml` machine credentials, server WSS connectivity, `.daemon-state.json` delivery/recovery journals, `loop exec`, Loop MCP tools, and MaaS launch tokens.

## Hard Stops

- **Never modify DeepSeek Harness host source**: all integration stays inside `@pingkai/loop-dsh` using public/Cordis plugin surfaces.
- **Pure JS/TS package only**: never reintroduce native C/C++ FFI addons (`koffi`, `node-gyp`) or reverse tunnel stacks (`@libp2p/yamux`).
- **No direct Loop data-plane bypass**: OAuth tokens (`loop.machine.bootstrap`) are strictly for `/api/v1/auth/oauth/*` login and bootstrap. Never call Loop workspace, message, task, knowledge, or MCP APIs directly from this plugin; route runtime operations through `loop daemon`.
- **Daemon-internal `/api/internal/runtimes/deepseek-harness/*` contract**: always authenticate to the numeric loopback `baseUrl` from `daemon.json` with `X-Loop-Control-Token` and **no** `Origin` header. Never move local daemon bridge endpoints under `/api/v1/*`.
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
