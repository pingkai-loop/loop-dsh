# Developer Architecture & Code Map (`@pingkai/loop-dsh`)

> Implementation map for contributors and coding agents. Normative product and protocol rules live in [`SPECS.md`](../SPECS.md).

## 1. System Topology

```text
+-------------------------------------------------------------------+
| Host Computer                                                     |
|                                                                   |
|  +-----------------------------+    X-Loop-Control-Token (WS/HTTP)|
|  | DeepSeek Harness +          | <==============================> |
|  | @pingkai/loop-dsh (Pure JS) |   127.0.0.1:<port>/api/internal/ |
|  +-----------------------------+   runtimes/deepseek-harness/*    |
|        |                                         ^                |
|        | 1. OAuth PKCE (/api/v1/auth/oauth/*)    |                |
|        | 2. loop connect / loop upgrade          v                |
|        |                           +---------------------------+  |
|        |                           | loop daemon               |  |
|        |                           | (Desktop or ~/.loop/bin/) |  |
|        |                           +---------------------------+  |
+--------|-----------------------------------------|----------------+
         | HTTPS (bootstrap only)                  | WSS + HTTPS (runtime)
         v                                         v
+-------------------------------------------------------------------+
| Loop Server                                                       |
| - OAuth 2.1 PKCE + Machine/Agent Bootstrap (/api/v1/auth/oauth/*) |
| - Standard Machine + Agent (runtime="deepseek-harness")           |
| - Canonical scope_messages + OriginAgentFenceID echo fencing      |
+-------------------------------------------------------------------+
```

## 2. Package & Source Layout

Repository workspace root delegates build/typecheck/test scripts to `plugins/loop-dsh/`:

| File | Responsibility |
| --- | --- |
| `plugins/loop-dsh/src/index.ts` | Cordis plugin entry (`apply`), registers `ctx.loopDsh` (`LoopDshService`) and manages plugin disposal. |
| `plugins/loop-dsh/src/service.ts` | High-level coordinator combining `ConfigStore`, `DaemonManager`, `RuntimeBridge`, `LocalTurnSyncClient`, and `loginAndBootstrap`. |
| `plugins/loop-dsh/src/resource-links.ts` | Shared canonical Loop resource URLs for readable composer references and sidebar navigation. |
| `plugins/loop-dsh/src/catalog.ts` | Paginated Agent/knowledge discovery through the daemon for public DSH input triggers, with server/workspace/Agent identity fences. |
| `plugins/loop-dsh/src/model-catalog.ts` | Metadata-only DSH model picker registration, with per-call native Session credentials. Upstream keys and business authorization remain in Loop/Daemon. |
| `plugins/loop-dsh/src/workspace-routing.ts` | Public DSH workspace and Session placement: default conversations, first name matching, and stable ID reuse. Business permissions stay in Loop. |
| `plugins/loop-dsh/src/capability-guide.ts` | Optional capability-level guidance returned by `loop_guide`; full manuals are not part of every Session's default prompt. |
| `plugins/loop-dsh/src/config.ts` | Atomic `0600` persistence for `config.json` (schema v2: connection `enabled`/generation, `loopServerUrl`, `loopConfigDir`, `loopBinaryPath`, `autoDownloadBinary`, `oauth`, `binding`, `sessionSyncModes`). |
| `plugins/loop-dsh/src/oauth-bootstrap.ts` | OAuth 2.1 public client registration, loopback callback listener, S256 PKCE code exchange, token refresh/revoke, and `/api/v1/auth/oauth/bootstrap` provisioning. |
| `plugins/loop-dsh/src/daemon-manager.ts` | Single-instance receipt discovery; explicit/managed/bundled binary selection; SHA-256 verification and atomic archive installation into `~/.loop/bin/loop`; sanitized `loop daemon` / `loop connect` / `loop upgrade` execution. Source-only PATH/download remains a compatibility fallback. |
| `plugins/loop-dsh/src/runtime-bridge.ts` | Reconnecting WebSocket JSON-RPC 2.0 client for `/api/internal/runtimes/deepseek-harness/attach` and Cordis host session adapter (`LOOP_RUNTIME_SOURCE_KIND = "loop-runtime"`). |
| `plugins/loop-dsh/src/host-runtime-services.ts` | Session-scoped system instructions, model binding, Loop MCP, and `loop_exec({argv:[group,action],input:{...}})`; the bridge serializes optional input once and installs credentials only in the child environment, never global `process.env`. |
| `plugins/loop-dsh/src/local-session-admission.ts` | Uses the public host maintenance gate to admit tools before waking input reaches model/tool capture; retains authority while a root or descendant is active, releases it at idle/disposal, and reconciles active sessions after reconnect. |
| `plugins/loop-dsh/src/local-turn-sync.ts` | Bridges local DSH session turns to `/api/internal/runtimes/deepseek-harness/{bindings,local-turns}` while honoring `local_only` privacy mode and `loop-runtime` echo suppression. Before daemon acceptance, transient failures retain ordered in-memory requests with stable IDs; acceptance hands durability to the existing daemon queue. |
| `plugins/loop-dsh/src/cli.ts` | Standalone `loop-dsh` CLI (`status`, `configure`, `login`, `connect`, `sync-mode`, `upgrade`, `disconnect`). |
| `plugins/loop-dsh/src/client.ts` / `connection-ui.ts` | DSH Settings → Loop and its owner-authenticated DSH connection RPC. Browser UI never receives the daemon control token. |
| Resource reference navigation in `client.ts` / `service.ts` | Public Sidebar resource handler opens `/mentions/...` using the original session's native server/workspace metadata (or a canonical full link's original destination). References and global panels share `LoopPageFrame` and Loop's existing `external-global-page` cookie session; Loop owns resource parsing, readers and authorization. No OAuth/Agent/daemon credential is forwarded to the frame. |
| `skills/loop-dsh/SKILL.md` | Agent skill teaching attached DSH sessions how to use `loop exec` and Loop MCP tools. |

## 3. Local File Locations

- `~/.loop/run/daemon.json`: canonical `loop daemon` receipt (`baseUrl`, `controlToken`, `instanceId`, `pid`).
- `~/.loop/bin/loop` (`%USERPROFILE%\.loop\bin\loop.exe` on Windows): standalone headless Loop CLI/daemon binary.
- `~/.loop/servers.yaml`: `Machine` credentials owned exclusively by `loop daemon`.
- `<dshHome>/loop-dsh/config.json` (default `~/.dsh/loop-dsh/config.json`, overridable with `LOOP_DSH_STATE_DIR` or `--state-dir`): plugin configuration, OAuth refresh metadata, active `(workspaceId, machineId, agentId)` binding, and per-session `sessionSyncModes`. CLI `--dsh-home` must identify the running DSH host's home.

## 4. Development & End-to-End Verification

```bash
# Install dependencies, typecheck, and run unit + mock bridge tests
npm run bootstrap
npm run check
npm test

# Run real-daemon integration against a compiled headless loop binary.
# The fixture uses a simulated OAuth server and does not prove real DSH/model execution.
LOOP_HEADLESS_BIN=/tmp/loop-headless npm test
```

The CLI configures and connects the daemon; only a live DSH host with a real session adapter attaches the runtime. Prompt RPC acknowledgement follows durable inbox persistence, while model execution continues asynchronously. Verify completion through streamed terminal events and canonical Loop message/task readback.

Host-created local sessions use daemon `sessions/attach` with their exact ID and original cwd. Admission, local sync, and the Settings session selector share classification of the daemon's persistent bindings plus live context, so a plugin restart does not reinterpret a native Worker session or another Agent's session as the selected local SuperAgent. The resulting `hostSessionOnly` stream installs scoped native tools while preserving the DSH model and local turn ownership. Subagents inherit the parent's existing authority rather than creating a separate Agent identity. Runtime protocol and release semantics are defined in [daemon-runtime-protocol](../specs/architecture/daemon-runtime-protocol.md).

Universal release packages (`loop-dsh.tgz`) include six platform archives (Darwin/Linux/Windows × x64/arm64) selected by an explicit SHA-256 manifest, and releases also publish smaller single-platform packages (`loop-dsh-<platform>-<arch>.tgz`, built with `--target <platform>-<arch>`) with matching `os`/`cpu` package guards. Startup prefers a live daemon, then an explicit binary, the managed configuration-directory binary, and the bundled artifact before source-only fallbacks. `--platform-package` remains supported for 1-artifact manifests; a single-platform build covers only its declared platform and is not proof of all-platform compatibility. See [product setup](../specs/product/README.md) and [build-release.mjs](../plugins/loop-dsh/scripts/build-release.mjs).

Use the [Super Agent API guide](./super-agent-api.html) for installation, exact CLI/MCP usage, wire contracts, and the DSH code walkthrough. The [acceptance method](./testing/daemon-runtime-acceptance.md) and [scenario catalog](./testing/daemon-runtime-cases.json) separate real-daemon checks, real DSH/model journeys, and Web/Desktop acceptance; none substitutes for another.
