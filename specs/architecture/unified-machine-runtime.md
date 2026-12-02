# Unified Machine + Attached `deepseek-harness` Runtime Architecture

> Canonical path: `specs/architecture/unified-machine-runtime.md`
> Status: living-spec
> Scope: architectural decision, responsibility boundaries, lifecycle, and engineering invariants for `@pingkai/loop-dsh`.

## 1. Core Architectural Decision

`@pingkai/loop-dsh` integrates DeepSeek Harness (DSH) into Loop by registering the host computer as a workspace **`Machine`** running **`loop daemon`**, attaching DSH as the local **`deepseek-harness` `Runtime`**, and operating as a standard workspace **`Agent`** (including native `isSuperAgent` support):

1. **Install Plugin**: pure-JS/TS Cordis plugin (`@pingkai/loop-dsh`) with zero native C/C++ addons and zero modifications to DSH host source.
2. **OAuth 2.1 + PKCE Authentication**: browser consent against `/api/v1/auth/oauth/*` issues a `loop.machine.bootstrap` token and calls `/api/v1/auth/oauth/bootstrap` to provision or reuse the workspace `Machine` (`connectToken`) + `deepseek-harness` `Agent` + `daemonArtifact`.
3. **Start the bundled daemon**. The plugin verifies its bundled platform archive and starts one headless daemon in its private profile. It reuses a running instance only when the receipt identifies the same packaged daemon. The private profile defaults to `<stateDir>/daemon`. An explicit data root uses `<root>/dsh-daemon`. The verified executable lives at `bin/<archive-sha256>/loop` (`loop.exe` on Windows).
4. **Attach Runtime & Sync Sessions**: the running DSH host connects its real session adapter over loopback to `/api/internal/runtimes/deepseek-harness/attach` using `X-Loop-Control-Token` so Loop dispatches live turns into DSH sessions while local turns in `synced` sessions mirror back with echo fencing. CLI login/connect performs bootstrap and daemon setup; it does not attach a substitute runtime.

## 2. Two Integration Approaches Compared

When integrating an external host such as DeepSeek Harness with Loop, there are two architectural options:

- **Approach A — Unified `Machine` + `loop daemon` + Attached `Runtime` + Standard `Agent` (Selected)**: `@pingkai/loop-dsh` acts as a thin local runtime adapter behind `loop daemon`, reusing Loop's native machine transport, agent identity, delivery journal, and tool gateways.
- **Approach B — Direct Host-to-Server Protocol Bypassing `loop daemon` (Not Adopted)**: the plugin connects directly to Loop Server with standalone agent credentials, custom inbox/outbox sync queues, and dedicated REST action wrappers.

| Dimension | Approach A: Unified `Machine` + `loop daemon` + Attached `Runtime` (Selected) | Approach B: Direct Host-to-Server Protocol (Not Adopted) |
| --- | --- | --- |
| **Agent Identity & Permissions** | Uses Loop's standard `Agent` and IAM model; works seamlessly across channels, threads, DMs, Tasks, Knowledge Bases, DataSpaces, Dashboards, and Workflows. | Splits identity and authorization into a parallel track that drifts from built-in runtimes. |
| **Delivery & Crash Recovery** | Inherits `loop daemon`'s `.daemon-state.json` single-writer delivery ownership, turn-target reply routing, cancellation, and crash recovery. | Requires re-implementing local persistence queues, retries, and deduplication inside the plugin. |
| **Tooling & MaaS Parity** | Receives full `loop exec`, process-scoped Loop MCP, Extension catalog, and MaaS launch credentials automatically from `loop daemon`. | Custom REST wrappers lag behind new `loop exec` and MCP capabilities. |
| **Credential Isolation** | `loop daemon` exclusively owns `servers.yaml` Machine credentials; the host receives only session-scoped runtime capabilities and keeps them out of process-global environment and public UI/status output. | Exposes long-lived workspace data-plane tokens inside the host plugin process. |
| **Portability & Coexistence** | Private bundled executable and isolated profile on macOS, Linux and Windows. | Requires a separate implementation of Machine connectivity. |
| **Bidirectional Session UX** | Live JSON-RPC turn streaming plus `OriginAgentFenceID` echo fencing and per-session `synced` / `local_only` modes. | Requires out-of-band log scraping and complex echo suppression. |

Approach A is optimal across security, reliability, capability parity, and maintainability, and defines the architecture of `@pingkai/loop-dsh`.

## 3. Responsibility Boundaries

| Component | Owns | Non-Responsibilities |
| --- | --- | --- |
| **`@pingkai/loop-dsh` plugin** | OAuth PKCE, bootstrap, private daemon provisioning, DSH attachment and session sync modes. | Workspace Machine credential storage, direct business API calls and native addons. |
| **Local `loop daemon`** | `servers.yaml` machine credentials; server WSS connection; `.daemon-state.json` delivery/recovery journal, including fixed-destination local-turn upload retention and retry; `LOOP_EXEC_*` + Loop MCP + MaaS bridges; `(agentId, loopScopeKey) <-> dshSessionId` persistence; forwarding `/local-turns` to Loop Server after live host identity/privacy checks. | Bundling DSH Node runtime code or modifying DSH host files. |
| **Loop Server** | `/api/v1/auth/oauth/*` PKCE & bootstrap; `Machine` + `Agent` records; IAM/grants; canonical `scope_messages` and `OriginAgentFenceID` echo suppression. | Host-specific UI or local DSH transcript files. |

The DSH inbox and transcript own durable local input acceptance and surfacing. The daemon owns delivery/recovery decisions; the plugin reconstructs input status from host records rather than adding another delivery database. A prompt acknowledgement follows persistence and does not wait for model completion. Instructions, model selection, MCP and Exec are scoped to the DSH session context.

Host-created root sessions obtain native tools via the daemon's session admission API using their existing DSH ID and cwd. The resulting host-only stream installs scoped capability without starting a model turn or replacing the host model; local transcript projection still has one owner in `local-turn-sync.ts`. Subagents inherit the parent's existing authority, and do not create independent business identities. Exact wire and lifecycle behavior are defined in [daemon-runtime-protocol](daemon-runtime-protocol.md).

Native Super Agent permissions and session-mode rules remain Server-owned. The plugin must not introduce its own Human impersonation or approval layer. The Settings connection panel uses DSH's authenticated owner connection; it does not expose the daemon control capability to a browser. Setup, persistent `enabled` state, disconnect/reconnect and configuration locations are specified in the [product contract](../product/README.md).

## 4. Environment Hygiene & Single-Instance Daemon Rules

1. The plugin verifies its bundled platform archive and starts one headless daemon in its private profile. It reuses a running instance only when the receipt identifies the same packaged daemon. Check ownership before sending a control token. Foreign instances retain their ports, binaries and credentials.
2. **Environment Variable Scrubbing**: whenever `@pingkai/loop-dsh` spawns `loop daemon`, or `loop connect` (for example from inside an existing agent session), it MUST strip all `LOOP_EXEC_*`, `LOOP_AGENT_*`, `LOOP_MCP_*`, and `LOOP_HARNESS_*` environment variables from the child process environment.
3. The private profile defaults to `<stateDir>/daemon`. An explicit data root uses `<root>/dsh-daemon`. The verified executable lives at `bin/<archive-sha256>/loop` (`loop.exe` on Windows). Missing or corrupt bundles fail installation. A newly registered Machine includes a persistent private profile ID in its name.

## 5. Architectural Invariants

1. DeepSeek Harness host source files outside this plugin are never modified.
2. `@pingkai/loop-dsh` remains pure JavaScript/TypeScript with zero native C/C++ addons.
3. OAuth tokens (`loop.machine.bootstrap`) are used strictly for `/api/v1/auth/oauth/*` login and bootstrap; all runtime traffic after bootstrap flows through `loop daemon`.
4. Local daemon runtime bridge endpoints always use `/api/internal/runtimes/deepseek-harness/*` over numeric loopback with `X-Loop-Control-Token` and no `Origin` header.
5. Loop-dispatched turns always carry `source.kind = "loop-runtime"` so `local-turn-sync.ts` suppresses self-echo uploads while honoring `synced` / `local_only` session modes.
6. Disabled and `local_only` configurations prevent local content upload inside the plugin, including while asynchronous daemon discovery is in flight. Changing privacy mode does not promise historical backfill.
