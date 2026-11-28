# Unified Machine + Attached `deepseek-harness` Runtime Architecture

> Canonical path: `specs/architecture/unified-machine-runtime.md`
> Status: living-spec
> Scope: architectural decision, responsibility boundaries, lifecycle, and anti-regression invariants for `@pingkai/loop-dsh`.

## 1. Core Architectural Decision

`@pingkai/loop-dsh` integrates a DeepSeek Harness (DSH) installation into Loop by registering the host computer as a standard workspace **`Machine`** running **`loop daemon`**, attaching DSH as the local **`deepseek-harness` `Runtime`**, and binding a standard workspace **`Agent`** (including native `isSuperAgent` support).

End-to-end flow:
1. **Install Plugin**: pure-JS/TS Cordis plugin (`@pingkai/loop-dsh`), zero native C/C++ addons, zero edits to DSH host source.
2. **OAuth 2.1 + PKCE Authentication**: browser consent against `/api/v1/auth/oauth/*` issues a `loop.machine.bootstrap` token and calls `/api/v1/auth/oauth/bootstrap` to provision or reuse the workspace `Machine` (`connectToken`) + `deepseek-harness` `Agent` + `daemonArtifact`.
3. **Set Up & Start `loop daemon`**: reuses an already-running Loop Desktop or CLI `loop daemon` via `~/.loop/run/daemon.json`, or downloads + SHA-256-verifies the standalone headless CLI (`~/.loop/bin/loop` or `%USERPROFILE%\.loop\bin\loop.exe`), starts `loop daemon`, and executes `loop connect`.
4. **Attach Runtime & Sync Sessions**: connects over loopback to `/api/internal/runtimes/deepseek-harness/attach` using `X-Loop-Control-Token` so Loop dispatches live turns into DSH sessions (`LOOP_EXEC_*` + Loop MCP injected) while local DSH turns in `synced` sessions mirror back to Loop with echo fencing.

## 2. Why Standalone External-Agent Architecture Was Replaced

Earlier iterations modeled external hosts as a separate "external agent" species with dedicated OAuth runtime tokens, custom REST action wrappers, local SQLite/JSON upload queues, `koffi` native keychain bindings, and yamux reverse worksite tunnels. That design caused structural problems and is permanently retired:

- **Split Identity & Permissions**: maintaining separate external-agent grants and action endpoints duplicated Loop's native `Agent`, IAM, Task, Knowledge Base, and Workflow authorization rules.
- **Duplicate Delivery & Sync State**: custom polling/capture queues competed with `loop daemon`'s `.daemon-state.json` single-writer delivery and crash-recovery journal.
- **Tooling Parity Lag**: custom external REST wrappers lagged behind `loop exec` and Loop's process-scoped MCP server, whereas `loop daemon` provides full `loop exec` + MCP + Extension + MaaS parity automatically.
- **Fragile Native Packaging**: native FFI (`koffi`) and reverse tunnel (`@libp2p/yamux`) dependencies broke cross-platform plugin installation and upgrades.

By making `@pingkai/loop-dsh` a thin local runtime adapter behind `loop daemon`, DSH agents are first-class Loop `Agent`s with identical capabilities, governance, and reliability.

## 3. Responsibility Boundaries

| Component | Owns | Must Never Own |
| --- | --- | --- |
| **`@pingkai/loop-dsh` Plugin** | OAuth PKCE login & `/oauth/bootstrap` invocation; `loopServerUrl` & plugin config (`config.json`); `~/.loop/run/daemon.json` discovery; SHA-256 headless CLI download & `loop daemon` / `loop connect` / `loop upgrade` invocation; loopback `/api/internal/runtimes/deepseek-harness/*` client; DSH Cordis session adapter & `synced`/`local_only` mode selection. | Workspace `machineApiKey` storage; direct calls to Loop workspace/message/task/KB REST APIs; custom retry/outbox databases; native addons (`koffi`) or reverse tunnels (`yamux`). |
| **Local `loop daemon`** | `servers.yaml` machine credentials; server WSS connection; `.daemon-state.json` delivery/recovery journal; `LOOP_EXEC_*` + Loop MCP + MaaS bridges; `(agentId, loopScopeKey) <-> dshSessionId` persistence; forwarding `/local-turns` to Loop Server. | Bundling DSH Node runtime code or modifying DSH host files. |
| **Loop Server** | `/api/v1/auth/oauth/*` PKCE & bootstrap; `Machine` + `Agent` records; IAM/grants; canonical `scope_messages` and `OriginAgentFenceID` echo suppression. | Dedicated external-agent, host-sync, worksite, or parallel collaboration tables. |

## 4. Environment Hygiene & Single-Instance Daemon Rules

1. **Single-Instance Reuse First**: before spawning `loop daemon`, `DaemonManager` MUST inspect `<loopConfigDir>/run/daemon.json` (`~/.loop/run/daemon.json` by default) and probe `/api/internal/runtimes/deepseek-harness/status` with `X-Loop-Control-Token`. If a healthy Loop Desktop or CLI daemon is already running, `@pingkai/loop-dsh` attaches to it instead of spawning a duplicate daemon.
2. **Environment Variable Scrubbing**: whenever `@pingkai/loop-dsh` spawns `loop daemon`, `loop connect`, or `loop upgrade` (for example from inside an existing agent session), it MUST strip all `LOOP_EXEC_*`, `LOOP_AGENT_*`, `LOOP_MCP_*`, and `LOOP_HARNESS_*` environment variables from the child process environment.
3. **Verified Binary Provisioning & Self-Upgrade**: downloaded headless CLI tarballs (`.tar.gz`) MUST pass exact SHA-256 verification before atomic installation into `~/.loop/bin/loop` (`loop.exe` on Windows). Subsequent updates run through `loop upgrade`.

## 5. Anti-Regression Guardrails

Contributors and coding agents MUST NOT:
1. Modify DeepSeek Harness host source files outside this plugin repository.
2. Add native Node addons (`koffi`, `node-gyp`) or reverse tunnel transports (`@libp2p/yamux`).
3. Call Loop product APIs (`/api/v1/workspaces/...`) directly from `@pingkai/loop-dsh` using OAuth tokens; all runtime traffic after bootstrap goes through `loop daemon`.
4. Use `/api/v1/*` paths for local daemon runtime bridge endpoints; daemon-internal routes always use `/api/internal/runtimes/deepseek-harness/*` with `X-Loop-Control-Token` and no `Origin` header.
5. Remove `source.kind = "loop-runtime"` echo tagging on Loop-dispatched turns.
