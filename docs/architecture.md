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
| `plugins/loop-dsh/src/config.ts` | Atomic `0600` persistence for `config.json` (schema v2: `loopServerUrl`, `loopConfigDir`, `loopBinaryPath`, `autoDownloadBinary`, `oauth`, `binding`, `sessionSyncModes`). |
| `plugins/loop-dsh/src/oauth-bootstrap.ts` | OAuth 2.1 public client registration, loopback callback listener, S256 PKCE code exchange, token refresh/revoke, and `/api/v1/auth/oauth/bootstrap` provisioning. |
| `plugins/loop-dsh/src/daemon-manager.ts` | Single-instance `~/.loop/run/daemon.json` receipt discovery, SHA-256 `.tar.gz` headless CLI download into `~/.loop/bin/loop`, sanitized `loop daemon` / `loop connect` / `loop upgrade` execution. |
| `plugins/loop-dsh/src/runtime-bridge.ts` | Reconnecting WebSocket JSON-RPC 2.0 client for `/api/internal/runtimes/deepseek-harness/attach` and Cordis host session adapter (`LOOP_RUNTIME_SOURCE_KIND = "loop-runtime"`). |
| `plugins/loop-dsh/src/local-turn-sync.ts` | Bridges local DSH session turns to `/api/internal/runtimes/deepseek-harness/{bindings,local-turns}` while honoring `local_only` privacy mode and `loop-runtime` echo suppression. |
| `plugins/loop-dsh/src/cli.ts` | Standalone `loop-dsh` CLI (`status`, `configure`, `login`, `connect`, `sync-mode`, `upgrade`, `disconnect`). |
| `skills/loop-dsh/SKILL.md` | Agent skill teaching attached DSH sessions how to use `loop exec` and Loop MCP tools. |

## 3. Local File Locations

- `~/.loop/run/daemon.json`: canonical `loop daemon` receipt (`baseUrl`, `controlToken`, `instanceId`, `pid`).
- `~/.loop/bin/loop` (`%USERPROFILE%\.loop\bin\loop.exe` on Windows): standalone headless Loop CLI/daemon binary.
- `~/.loop/servers.yaml`: `Machine` credentials owned exclusively by `loop daemon`.
- `<dshProfileHome>/loop-dsh/config.json` (or `~/.loop/plugins/loop-dsh/config.json`): plugin configuration, OAuth refresh metadata, active `(workspaceId, machineId, agentId)` binding, and per-session `sessionSyncModes`.

## 4. Development & End-to-End Verification

```bash
# Install dependencies, typecheck, and run unit + mock bridge tests
npm run bootstrap
npm run check
npm test

# Run full E2E integration against a compiled headless loop binary
# (automatically tests SHA-256 tarball auto-download, daemon startup, WS attach, and local-turn sync)
LOOP_HEADLESS_BIN=/tmp/loop-headless npm test
```
