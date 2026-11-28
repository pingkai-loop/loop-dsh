# OAuth Bootstrap & Daemon Runtime Bridge Protocol

> Canonical path: `specs/architecture/daemon-runtime-protocol.md`
> Status: living-spec
> Scope: wire contracts between `@pingkai/loop-dsh`, Loop Server (`/api/v1/auth/oauth/*`), and local `loop daemon` (`/api/internal/runtimes/deepseek-harness/*`).

## 1. Server OAuth 2.1 + PKCE Bootstrap (`/api/v1/auth/oauth/*`)

`oauth-bootstrap.ts` implements public-client OAuth 2.1 with mandatory S256 PKCE against `loopServerUrl`:

1. **Dynamic Client Registration (`POST /api/v1/auth/oauth/register`)**:
   - Registers a loopback redirect URI (`http://127.0.0.1:<ephemeralPort>/oauth/callback`) with `token_endpoint_auth_method: "none"`, `grant_types: ["authorization_code", "refresh_token"]`, and `response_types: ["code"]`.
2. **Browser Authorization (`GET / POST /api/v1/auth/oauth/authorize`)**:
   - Requests `scope = "loop.machine.bootstrap offline_access"`, `resource = "<serverUrl>/api/v1/auth/oauth/bootstrap"`, `code_challenge_method = "S256"`, `code_challenge`, and random `state`.
3. **Token Exchange (`POST /api/v1/auth/oauth/token`)**:
   - Sends `application/x-www-form-urlencoded` with `grant_type=authorization_code`, `client_id`, `code`, `redirect_uri`, `code_verifier`, and `resource`.
   - Stores `clientId`, `grantId`, and rotated `refreshToken` in restricted `config.json` (`0600`); access tokens stay in memory only for bootstrap calls.
4. **Bootstrap Inspection & Provisioning**:
   - `GET /api/v1/auth/oauth/bootstrap/context`: lists the authorized workspace, reusable owned `machines`, reusable `deepseek-harness` `agents`, and recommended `daemonArtifact` (`version`, `archiveUrl`/`downloadUrl`, `sha256`).
   - `POST /api/v1/auth/oauth/bootstrap`: idempotently creates or reuses the target `Machine` (returning one-time `connectToken`) and creates or updates the target `deepseek-harness` `Agent` (`isSuperAgent` supported).

## 2. Local Daemon Discovery (`~/.loop/run/daemon.json`)

`daemon-manager.ts` reads `<loopConfigDir>/run/daemon.json` containing:
- `instance_id` / `instanceId`
- `pid`
- `base_url` / `baseUrl` (numeric loopback `http://127.0.0.1:<port>`)
- `control_token` / `controlToken`

Every HTTP or WebSocket request to `/api/internal/runtimes/deepseek-harness/*` MUST:
- Target the numeric loopback `baseUrl` from `daemon.json`;
- Supply `X-Loop-Control-Token: <controlToken>`;
- Omit any `Origin` header (`loop daemon` rejects browser `Origin` headers with `403`).

## 3. Daemon-Internal Runtime Endpoints (`/api/internal/runtimes/deepseek-harness/*`)

### 3.1 `GET /api/internal/runtimes/deepseek-harness/attach` (WebSocket JSON-RPC 2.0)

`runtime-bridge.ts` maintains a reconnecting WebSocket session with `loop daemon`:

1. **Handshake (`initialize`)**:
   - Daemon sends JSON-RPC request `initialize`; plugin replies with `{ protocolVersion: 1, hostVersion, dshHome, capabilities: DSH_REQUIRED_CAPABILITIES }`.
2. **Daemon -> Plugin Requests**:
   - `session/open`: opens or resumes `sessionId` for `(agentId, loopScopeKey)` with `workDir`, `provider`, `model`, `loopEnv` (`LOOP_EXEC_BASE_URL`, `LOOP_EXEC_TOKEN_FILE`, MCP config), `baseInstructions`, and `developerInstructions`.
   - `session/prompt`: executes a turn (`clientInputId`, `messageId`, `content`, `interrupt`) inside the live DSH session with `source = { kind: "loop-runtime", agentId, loopScopeKey, messageId }`.
   - `session/interrupt` / `session/cancel`: aborts the active turn cleanly.
   - `session/input-status`: queries idempotency state (`accepted` / `surfaced` / `completed`) for `clientInputId`.
   - `shutdown`: detaches the bridge cleanly.
3. **Plugin -> Daemon Notifications** (monotonic per-session `seq`):
   - `session.input-surfaced`: confirms the prompt was accepted into the DSH transcript.
   - `session.status`: reports `busy` / `idle` / `error` transitions.
   - `session.event`: streams assistant deltas, tool calls/results, subagent lifecycle events, usage metrics, and turn completion.

### 3.2 `GET /api/internal/runtimes/deepseek-harness/status`

Returns `{ attached, daemonInstanceId, protocolVersion, hostVersion, dshHome, capabilities, activeStreams }`. Used for health checks and single-instance daemon reuse verification.

### 3.3 `GET | PUT /api/internal/runtimes/deepseek-harness/bindings`

Reads or updates durable `(agentId, loopScopeKey) <-> dshSessionId` bindings and per-session `syncMode` (`"synced"` | `"local_only"`).

### 3.4 `POST /api/internal/runtimes/deepseek-harness/local-turns`

`local-turn-sync.ts` observes local DSH user/assistant turns:
- Turns carrying `source.kind === "loop-runtime"` are skipped immediately (local echo guard).
- Sessions configured with `syncMode === "local_only"` are skipped and remain strictly local.
- Sessions with `syncMode === "synced"` POST `{ agentId, dshSessionId, role, content, clientMessageId, target }` to `/api/internal/runtimes/deepseek-harness/local-turns`. `loop daemon` forwards the payload to `POST /api/v1/workspaces/:workspaceId/agents/:agentId/runtime/host-sessions/messages`, where Loop Server applies `OriginAgentFenceID = agentId` so `@`-mentioned teammates wake normally without re-waking the originating DSH agent.
