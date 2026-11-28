# Unified Machine + Attached `deepseek-harness` Runtime Architecture

> Canonical path: `specs/architecture/unified-machine-runtime.md`
> Status: living-spec
> Scope: architectural decision, responsibility boundaries, lifecycle, and engineering invariants for `@pingkai/loop-dsh`.

## 1. Core Architectural Decision

`@pingkai/loop-dsh` integrates DeepSeek Harness (DSH) into Loop by registering the host computer as a workspace **`Machine`** running **`loop daemon`**, attaching DSH as the local **`deepseek-harness` `Runtime`**, and operating as a standard workspace **`Agent`** (including native `isSuperAgent` support):

1. **Install Plugin**: pure-JS/TS Cordis plugin (`@pingkai/loop-dsh`) with zero native C/C++ addons and zero modifications to DSH host source.
2. **OAuth 2.1 + PKCE Authentication**: browser consent against `/api/v1/auth/oauth/*` issues a `loop.machine.bootstrap` token and calls `/api/v1/auth/oauth/bootstrap` to provision or reuse the workspace `Machine` (`connectToken`) + `deepseek-harness` `Agent` + `daemonArtifact`.
3. **Set Up & Start `loop daemon`**: reuses an already-running Loop Desktop or CLI `loop daemon` via `~/.loop/run/daemon.json`, or downloads + SHA-256-verifies the standalone headless CLI (`~/.loop/bin/loop` or `%USERPROFILE%\.loop\bin\loop.exe`), starts `loop daemon`, and executes `loop connect`.
4. **Attach Runtime & Sync Sessions**: connects over loopback to `/api/internal/runtimes/deepseek-harness/attach` using `X-Loop-Control-Token` so Loop dispatches live turns into DSH sessions (`LOOP_EXEC_*` + Loop MCP injected) while local DSH turns in `synced` sessions mirror back to Loop with echo fencing.

## 2. Two Integration Approaches Compared

When integrating an external host such as DeepSeek Harness with Loop, there are two architectural options:

- **Approach A — Unified `Machine` + `loop daemon` + Attached `Runtime` + Standard `Agent` (Selected)**: `@pingkai/loop-dsh` acts as a thin local runtime adapter behind `loop daemon`, reusing Loop's native machine transport, agent identity, delivery journal, and tool gateways.
- **Approach B — Direct Host-to-Server Protocol Bypassing `loop daemon` (Not Adopted)**: the plugin connects directly to Loop Server with standalone agent credentials, custom inbox/outbox sync queues, and dedicated REST action wrappers.

| Dimension | Approach A: Unified `Machine` + `loop daemon` + Attached `Runtime` (Selected) | Approach B: Direct Host-to-Server Protocol (Not Adopted) |
| --- | --- | --- |
| **Agent Identity & Permissions** | Uses Loop's standard `Agent` and IAM model; works seamlessly across channels, threads, DMs, Tasks, Knowledge Bases, DataSpaces, Dashboards, and Workflows. | Splits identity and authorization into a parallel track that drifts from built-in runtimes. |
| **Delivery & Crash Recovery** | Inherits `loop daemon`'s `.daemon-state.json` single-writer delivery ownership, turn-target reply routing, cancellation, and crash recovery. | Requires re-implementing local persistence queues, retries, and deduplication inside the plugin. |
| **Tooling & MaaS Parity** | Receives full `loop exec`, process-scoped Loop MCP, Extension catalog, and MaaS launch credentials automatically from `loop daemon`. | Custom REST wrappers lag behind new `loop exec` and MCP capabilities. |
| **Credential Isolation** | `loop daemon` exclusively owns `servers.yaml` machine credentials; the plugin stores zero workspace data-plane secrets. | Exposes long-lived workspace data-plane tokens inside the host plugin process. |
| **Portability & Coexistence** | Pure JS/TS package; shares a single `loop daemon` instance with Loop Desktop and CLI via `~/.loop/run/daemon.json`. | Competes with Desktop/CLI connections and requires platform-specific native credential modules. |
| **Bidirectional Session UX** | Live JSON-RPC turn streaming plus `OriginAgentFenceID` echo fencing and per-session `synced` / `local_only` modes. | Requires out-of-band log scraping and complex echo suppression. |

Approach A is optimal across security, reliability, capability parity, and maintainability, and defines the architecture of `@pingkai/loop-dsh`.

## 3. Responsibility Boundaries

| Component | Owns | Non-Responsibilities |
| --- | --- | --- |
| **`@pingkai/loop-dsh` Plugin** | OAuth PKCE login & `/oauth/bootstrap` invocation; `loopServerUrl` & plugin config (`config.json`); `~/.loop/run/daemon.json` discovery; SHA-256 headless CLI download & `loop daemon` / `loop connect` / `loop upgrade` invocation; loopback `/api/internal/runtimes/deepseek-harness/*` client; DSH Cordis session adapter & `synced`/`local_only` mode selection. | Workspace `machineApiKey` storage; direct calls to Loop workspace/message/task/KB REST APIs; custom retry/outbox databases; native C/C++ addons. |
| **Local `loop daemon`** | `servers.yaml` machine credentials; server WSS connection; `.daemon-state.json` delivery/recovery journal; `LOOP_EXEC_*` + Loop MCP + MaaS bridges; `(agentId, loopScopeKey) <-> dshSessionId` persistence; forwarding `/local-turns` to Loop Server. | Bundling DSH Node runtime code or modifying DSH host files. |
| **Loop Server** | `/api/v1/auth/oauth/*` PKCE & bootstrap; `Machine` + `Agent` records; IAM/grants; canonical `scope_messages` and `OriginAgentFenceID` echo suppression. | Host-specific UI or local DSH transcript files. |

## 4. Environment Hygiene & Single-Instance Daemon Rules

1. **Single-Instance Reuse First**: before spawning `loop daemon`, `DaemonManager` MUST inspect `<loopConfigDir>/run/daemon.json` (`~/.loop/run/daemon.json` by default) and probe `/api/internal/runtimes/deepseek-harness/status` with `X-Loop-Control-Token`. If a healthy Loop Desktop or CLI daemon is already running, `@pingkai/loop-dsh` attaches to it instead of spawning a second daemon.
2. **Environment Variable Scrubbing**: whenever `@pingkai/loop-dsh` spawns `loop daemon`, `loop connect`, or `loop upgrade` (for example from inside an existing agent session), it MUST strip all `LOOP_EXEC_*`, `LOOP_AGENT_*`, `LOOP_MCP_*`, and `LOOP_HARNESS_*` environment variables from the child process environment.
3. **Verified Binary Provisioning & Self-Upgrade**: downloaded headless CLI tarballs (`.tar.gz`) MUST pass exact SHA-256 verification before atomic installation into `~/.loop/bin/loop` (`loop.exe` on Windows). Subsequent updates run through `loop upgrade`.

## 5. Architectural Invariants

1. DeepSeek Harness host source files outside this plugin are never modified.
2. `@pingkai/loop-dsh` remains pure JavaScript/TypeScript with zero native C/C++ addons.
3. OAuth tokens (`loop.machine.bootstrap`) are used strictly for `/api/v1/auth/oauth/*` login and bootstrap; all runtime traffic after bootstrap flows through `loop daemon`.
4. Local daemon runtime bridge endpoints always use `/api/internal/runtimes/deepseek-harness/*` over numeric loopback with `X-Loop-Control-Token` and no `Origin` header.
5. Loop-dispatched turns always carry `source.kind = "loop-runtime"` so `local-turn-sync.ts` suppresses self-echo uploads while honoring `synced` / `local_only` session modes.
