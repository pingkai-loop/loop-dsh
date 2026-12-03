# Agent-Scoped Access Token Design (Loop + Loop-DSH)

> Canonical path: `docs/agent-access-token-design.md`
> Status: approved-design
> Scope: Headless, browser-free Access Token onboarding for external tools, scripts, CLIs, and host-attached runtimes (`@pingkai/loop-dsh` and custom integrations) within Loop's unified `Machine` + `loop daemon` + `Agent` architecture.

---

## 1. Design Goals & Hard Boundaries

### 1.1 Problem Statement

Loop's external integration API (`docs/external-integration-api.html`, `/api/local/v1/*`) routes all business capabilities (`exec`, `messages`, `notifications`, bidirectional `runtimes/:runtime/*`, `models/v1/*`) through a local `loop daemon`. Currently, onboarding a host and obtaining the bound `(workspaceId, machineId, agentId, ownerMemberId)` requires interactive browser OAuth 2.1 + S256 PKCE (`POST /api/local/v1/auth/login` with a local loopback callback `127.0.0.1:<port>/oauth/callback`).

For headless Linux servers, remote SSH environments, containers, CI/CD scripts, and CLI bots, opening a browser and handling a loopback redirect is inconvenient or impossible. Meanwhile, `POST /api/local/v1/auth/connect` (`connectToken` / `apiKey`) only binds a bare `Machine` and does not provision or resolve the `Agent` identity (`agentId`, `memberId`, `ownerMemberId`).

### 1.2 Architectural Invariants (Non-Negotiable)

1. **Stay strictly within the unified `Machine` + `loop daemon` + `Agent` architecture**:
   - External tools still run a local `loop daemon` and call `/api/local/v1/*` with `X-Loop-Control-Token` and no `Origin` header.
   - **No parallel server-side business API token track**: Access Tokens carry `scope = "loop.machine.bootstrap"` (without `offline_access`) and authorize **only** `/api/v1/auth/oauth/bootstrap/context`, `/api/v1/auth/oauth/bootstrap`, and `/api/v1/auth/oauth/revoke`. They are never accepted on workspace REST, MCP, or `loop exec` business endpoints.
2. **Agent-Scoped Identity & Authority**:
   - External tools operate as a workspace `Agent` (not as the Human account directly).
   - Access Tokens are created, viewed, and revoked inside **Loop Web → Agent Settings (`SettingsPanel`)** and are cryptographically pinned to **one exact `(workspace_id, authorized_user_id, agent_id)`**.
   - Client login payloads presenting an Agent-scoped Access Token **cannot** switch to another Agent, create an unintended duplicate Agent, rename the Agent, or escalate/toggle `isSuperAgent`. Server-side Agent Settings remain the sole authority.
3. **Revocation Semantics (Consistent with Browser OAuth)**:
   - Revoking an Access Token immediately invalidates that token so it can no longer be used for future bootstrap/login calls.
   - Already-connected `Machine`s retain their independent lifecycle under `/machines` (key rotation / deletion / eviction).
   - Deleting/archiving the Agent or transferring Agent ownership to another Human automatically fails closed for existing tokens.
4. **Zero Impact on Unrelated Logic**:
   - Existing browser OAuth 2.1 + S256 PKCE (`agent_id IS NULL`) continues working identically.
   - Existing `loop auth login --api-key`, `loop connect`, Managed Fleet agents, built-in CLI runtimes, DSH session sync/privacy (`synced` / `local_only`), echo fencing (`source.kind = "loop-runtime"`), and embedded page consent (`LoopAuthenticatedPage`) remain unaffected.
   - `@pingkai/loop-dsh` remains pure JS/TS with zero native addons and zero DSH host source modifications.

---

## 2. End-to-End Architecture & Flows

### 2.1 Token Format & Storage

- **Plaintext format**: `loop_at_<base64url-32-bytes>` (generated with `secret.NewToken(32)` prefixed with `loop_at_`).
- **Persistence**: Only `secret.HashToken(rawToken)` (SHA-256) is persisted in `external_oauth_access_tokens.token_hash`. Plaintext is returned **once** on creation and is **never** persisted on Loop Server, `loop daemon`, or `@pingkai/loop-dsh` (`config-v3.json`).
- **Grant reuse**: Reuses the existing `external_oauth_grants` + `external_oauth_access_tokens` tables with one additive nullable column `agent_id` on `external_oauth_grants`:
  - `oauth_client_id = "oac_access_token"` (built-in sentinel row in `external_oauth_clients`: `client_name = "Loop Agent Access Token"`, `redirect_uris_json = "[]"`, `token_endpoint_auth_method = "none"`, `status = "active"`).
  - `scope = "loop.machine.bootstrap"` (strictly omits `offline_access`; no refresh tokens are minted).
  - `resource = "<publicBaseUrl>/api/v1/auth/oauth/bootstrap"`.
  - `host_source = "access_token"`.
  - `device_label = <user-provided label>` (1–120 chars).
  - `agent_id = <target agentId>`.
  - `expires_at = created_at + expiresInDays` (default 30 days, valid range 1..365 days; `external_oauth_access_tokens.expires_at` matches `grant.expires_at`).

### 2.2 Login & Bootstrap Sequence

```text
1. Human (Loop Web):
   - Opens an existing non-fleet owned Agent's Settings (or creates a new "External Connection"
     unassigned Agent when 0 online Machines exist).
   - Configures Agent identity, Super Agent toggle, and resource capabilities (KB/Drive/etc.).
   - Clicks "Create Access Token" -> receives one-time `loop_at_...` plaintext.

2. External Client / CLI / DSH:
   - Calls local `loop daemon`:
       POST http://127.0.0.1:<port>/api/local/v1/auth/login
       Headers: X-Loop-Control-Token: <controlToken> (no Origin)
       Body: { "serverUrl": "https://...", "accessToken": "loop_at_...", "runtime": "<optional>" }

3. Local `loop daemon` (synchronous, no loopback listener, no browser):
   - GET  <serverUrl>/api/v1/auth/oauth/bootstrap/context  (Authorization: Bearer loop_at_...)
     -> returns workspace, owned machines, and the pinned Agent.
   - If local `servers.yaml` already has an enabled non-fleet Machine matching
     `(serverUrl, workspaceId)` in `bootstrapCtx.machines` and caller omitted `existingMachineId`,
     daemon automatically passes that `machineId` as `existingMachineId`.
   - POST <serverUrl>/api/v1/auth/oauth/bootstrap          (Authorization: Bearer loop_at_...)
     -> server validates `grant.AgentID`, locks Agent identity & `isSuperAgent`,
        creates/reuses host Machine, binds/transfers Agent to that Machine,
        returns one-time `connectToken` + Agent binding metadata.
   - POST <serverUrl>/api/v1/machine-connect-exchanges     ({ token: connectToken })
     -> daemon saves `machineApiKey` in `servers.yaml` and reconciles WSS connection.
   - Returns HTTP 200 synchronously:
       { "loginId": "login_...", "phase": "connected", "binding": { ... } }

4. External Client:
   - Uses `binding.agentId` immediately on `/api/local/v1/agents/:agentId/exec/*`,
     `/messages/*`, `/notifications/*`, or attaches bidirectional runtime via
     `/api/local/v1/runtimes/:runtime/*`.
```

---

## 3. Detailed Specification — `loop` Repository

Worktree: `/Users/flow/workspace/github/loop-agent-access-token` (branch `feat/agent-access-token`, based on `origin/main`).

### 3.1 TiDB Schema Migration & Bootstrap

1. Add a single migration file: `internal/infra/tidb/migrations/00559_external_oauth_grant_agent_id.sql`:
   - `-- +goose Up`:
     - `ALTER TABLE external_oauth_grants ADD COLUMN IF NOT EXISTS agent_id varchar(255) DEFAULT NULL;`
     - `CREATE INDEX IF NOT EXISTS external_oauth_grants_agent_idx ON external_oauth_grants (workspace_id, agent_id, created_at);`
     - Idempotent foreign key `fk_external_oauth_grants_agent` (`FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE CASCADE`) guarded by `information_schema.referential_constraints` `PREPARE`/`EXECUTE`.
     - **Dedicated single-Agent Machine isolation**:
       - `ALTER TABLE machines ADD COLUMN IF NOT EXISTS scoped_agent_id varchar(255) DEFAULT NULL;`
       - `CREATE INDEX IF NOT EXISTS machines_scoped_agent_idx ON machines (workspace_id, scoped_agent_id);`
       - Idempotent foreign key `fk_machines_scoped_agent` (`FOREIGN KEY (scoped_agent_id) REFERENCES agents (id) ON DELETE SET NULL`) guarded by `information_schema.referential_constraints` `PREPARE`/`EXECUTE`.
   - `-- +goose Down`:
     - `SELECT 1;` (preserve forward-only history rule).
2. Update `internal/infra/tidb/bootstrap.sql` so `CREATE TABLE external_oauth_grants` and `CREATE TABLE machines` match the exact columns, keys, and foreign keys above.
3. Must pass `bash guardrails/storage/tidb-migration-history.sh`.

### 3.2 Store Layer (`internal/agent/store/` & `internal/connector/store/`)

1. Add `AgentID string` field to `ExternalOAuthGrant` (no JSON tags on store models).
2. Add constant `ExternalOAuthClientAccessTokenID = "oac_access_token"`.
3. Update `loadActiveExternalOAuthGrantTx` and `ListExternalOAuthGrantsForUser` to scan `COALESCE(g.agent_id, '')` into `g.AgentID`.
4. **Fail-Closed Agent Ownership Verification in `loadActiveExternalOAuthGrantTx`**:
   - When `g.AgentID != ""`, query inside the same transaction:
     ```sql
     SELECT a.status, am.status, COALESCE(am.agent_owner_member_id, ''), COALESCE(m.type, '')
     FROM agents a
     JOIN members am
       ON am.id = a.member_id
      AND am.workspace_id = a.workspace_id
      AND am.type = 'agent'
     LEFT JOIN machines m
       ON m.id = a.machine_id
      AND m.workspace_id = a.workspace_id
     WHERE a.id = $1 AND a.workspace_id = $2
     ```
   - Reject with `reqerr.ErrUnauthorized` if not found, `a.status == 'archived'`, `am.status != 'active'`, `agent_owner_member_id != g.AuthorizedMemberID`, or `machineType == 'fleet'`.
5. Add methods on `*Service`:
   - `CreateAgentAccessTokenForUser(ctx, CreateAgentAccessTokenInput)` (`WorkspaceID, UserID, AgentID, Label, Resource, Scope, TokenHash, Now, ExpiresAt`):
     - In tx: verify active human member in active workspace (`members` + `workspaces`), verify `AgentID` exists in `WorkspaceID`, is not archived, its `agent_owner_member_id == authorized_member_id` (return `reqerr.ErrForbidden` otherwise), and its Machine (if any) is not `type = 'fleet'` (return `reqerr.BadRequest` for fleet agents).
     - Upsert sentinel client `oac_access_token` in `external_oauth_clients` (`INSERT IGNORE`).
     - Insert `external_oauth_grants` (`id = oag_...`, `agent_id = agentID`, `host_source = "access_token"`, `device_label = label`, `scope = "loop.machine.bootstrap"`) and `external_oauth_access_tokens` (`family_id = otf_...`).
   - `ListAgentAccessTokensForUser(ctx, userID, workspaceID, agentID, now)`:
     - Verify `userID` is the active owner of `agentID` in `workspaceID`.
     - Return grants with `workspace_id = $1 AND agent_id = $2 AND host_source = 'access_token'` ordered by `created_at DESC, id DESC`, computing `Status` (`active` / `expired` / `revoked`).
   - `RevokeAgentAccessTokenForUser(ctx, userID, workspaceID, agentID, grantID, now)`:
     - Verify `userID` is the active owner of `agentID` in `workspaceID` and grant matches `(workspace_id, agent_id, id)`.
     - Call `revokeExternalOAuthGrantTx(ctx, tx, grantID, ExternalGrantRevokedUser, now)`.
6. **Dedicated Single-Agent Machine Isolation (`machines.scoped_agent_id`)**:
   - Because exchanging a Machine `connectToken` returns `machines.api_key`, an Agent-scoped Access Token must **never** be able to attach to or extract the API key of an unscoped general-purpose Desktop Machine or another Agent's Machine.
   - `storeapp.Machine` (`internal/connector/store/runtime.go`, no JSON tags) adds `ScopedAgentID string`, scanned from `COALESCE(m.scoped_agent_id, '')`. `CreateScopedMachineForWorkspace(ctx, userID, workspaceID, name, scopedAgentID)` creates a Machine with `scoped_agent_id = scopedAgentID` after verifying active ownership and Machine quota.
   - `ListAgentsForMachine` (`internal/agent/store/service.go`) adds `AND (mach.scoped_agent_id IS NULL OR mach.scoped_agent_id = a.id)`.
   - `IssueAgentAuthTokenForMachine` (`internal/agent/store/service.go`) adds `AND (dm.scoped_agent_id IS NULL OR dm.scoped_agent_id = $1)` in the dedicated Machine check.
   - `CreateAgentForUser` (`internal/connector/store/agent_lifecycle.go`) rejects non-empty target Machines with `scoped_agent_id IS NOT NULL`, and `TransferAgentForUser` (`internal/connector/store/agent_transfer.go`) rejects target Machines with `scoped_agent_id IS NOT NULL AND scoped_agent_id <> agentID`.
   - Workspace `Machine` wire DTOs expose optional `scopedAgentId` (`omitempty`) so `/machines` displays and manages these Machines normally while `CreateAgentModal` and incompatible `TransferDialog` pickers hide dedicated external-Agent Machines.

### 3.3 Unassigned External Agent Cold-Start (`internal/connector/store/agent_lifecycle.go` & `internal/agent/api/web/agent_services.go`)

To prevent the "0 online machines -> cannot create Agent -> cannot get Access Token" deadlock:

1. In `internal/agent/api/web/agent_services.go` (`CreateAgent`):
   - If `machineID == ""`:
     - Only allow when `runtimecatalog.IsHostAttachedRuntime(input.Runtime)` (otherwise keep returning `400 machineId is required`).
     - Skip `managedFleetIDForMachine` and `resolveRuntimeSelection` machine probe; validate `runtimecatalog.IsHostAttachedRuntime(input.Runtime)` directly.
     - Default `Model = "host-default"` and `LLMMode = "local"` when not explicitly provided.
     - Skip `preWarmAgentRuntime` and `SyncMachineCatalog`; guard `machineID != ""` inside `provisionCloudMemoryForCreatedAgent` (or pass `""` safely so Cloud Memory provisions without touching an offline/absent machine).
2. In `internal/connector/store/agent_lifecycle.go` (`CreateAgentForUser` & `createAgentInWorkspace`):
   - **Keep `CreateAgentForUser`'s exact method signature** so all existing callers and AST guardrails remain unbroken.
   - When `strings.TrimSpace(machineID) == ""`:
     - Require `runtimecatalog.IsHostAttachedRuntime(params.Runtime)` and `strings.TrimSpace(userID) != ""` (reject otherwise).
     - Validate workspace membership directly via `loadRuntimeWorkspaceMemberForUpdate(ctx, tx, userID, workspaceID)` with `ownerUserID = userID`.
     - Resolve `sessionMode`: `agent` if `params.IsSuperAgent`, else validate explicit `params.SessionMode` or default to `conversation` without querying a machine daemon.
     - Change `INSERT INTO agents (..., machine_id, ...)` value from `$3` to `NULLIF($3, '')` so TiDB persists `NULL` instead of `""`.
   - Verify `TransferAgentForUser` (`internal/connector/store/agent_transfer.go`) smoothly binds an unassigned agent (`COALESCE(a.machine_id, '') == ""`, `params.SourceMachineID == ""`) to `targetMachineID`.

### 3.4 OAuth Bootstrap Convergence (`internal/agent/oauth/external_oauth.go` & `internal/server/oauth_bootstrap_provisioner.go`)

1. **`InspectBootstrapContext`**:
   - When `grant.AgentID != ""`:
     - Validate optional `runtimeType` query only when non-empty (`runtimecatalog.IsHostAttachedRuntime`); do not default `""` to `"deepseek-harness"`.
     - Filter `Machines` to **only** non-fleet machines with `m.ScopedAgentID == grant.AgentID` (never exposing unscoped Desktop Machines or other Agents' scoped Machines).
     - Filter `Agents` to the single agent matching `a.ID == grant.AgentID` (returning `reqerr.ErrUnauthorized` if missing).
   - When `grant.AgentID == ""`: keep exact existing behavior.
2. **`Bootstrap`**:
   - When `grant.AgentID != ""`:
     - If `strings.TrimSpace(input.ExistingAgentID) != ""` and `strings.TrimSpace(input.ExistingAgentID) != grant.AgentID`, return `reqerr.Forbidden("access token is bound to a different agent")`.
     - Validate `input.Runtime` only when non-empty (`runtimecatalog.IsHostAttachedRuntime`, else `400`).
     - Locate `existingAgent` with `a.ID == grant.AgentID` in `allAgents`; if absent, return `reqerr.ErrUnauthorized`.
     - **Runtime resolution**:
       - If `strings.TrimSpace(input.Runtime) != ""`: use `targetRuntime = strings.TrimSpace(input.Runtime)`.
       - If `strings.TrimSpace(input.Runtime) == ""`: preserve `existingAgent.Runtime` (if non-empty) or default to `"external-agent"` (never silently overwrite to `"deepseek-harness"`).
     - **Dedicated single-Agent Machine selection + Shared-Daemon Proof-of-Possession**:
       - Default pool is restricted strictly to `m.Type != "fleet" && m.ScopedAgentID == grant.AgentID`.
       - If `existingMachineID != ""`:
         - If it matches a Machine in the scoped pool (`m.ScopedAgentID == grant.AgentID`), reuse it.
         - Else if `strings.TrimSpace(input.ExistingMachineAPIKey) != ""`: verify in constant time (`subtle.ConstantTimeCompare`) that `existingMachineID` is an active non-fleet Machine owned by `grant.AuthorizedUserID` in `grant.WorkspaceID` with matching `api_key`. When verified (proving the local daemon ALREADY holds that Machine's credential, e.g. Loop Desktop's `~/.loop` or a shared headless VM daemon connecting a second Agent), reuse `existingMachineID` and promote `scoped_agent_id = NULL` if it was previously scoped to another Agent so existing Agents on that daemon stay online!
         - Otherwise return `reqerr.Forbidden("machine is not authorized for this agent access token")` (callers holding only `loop_at_...` can never access an unscoped Desktop Machine or another Agent's Machine).
       - Else match in the scoped pool by `strings.EqualFold(strings.TrimSpace(m.Name), machineName)` (or, when `strings.TrimSpace(input.MachineName) == ""` and `existingAgent.MachineID != ""`, reuse the scoped machine matching `existingAgent.MachineID` when `input.Hostname == ""` or `strings.EqualFold(m.Hostname, input.Hostname)`).
       - If no scoped Machine matches: create one via `CreateScopedUserMachine(ctx, grant.AuthorizedUserID, grant.WorkspaceID, machineName, grant.AgentID)`.
     - **Update pinned Agent without mutating owner-configured identity/permissions**:
       - Pass `DisplayName: nil` and `IsSuperAgent: nil` (ignoring client-provided `AgentName` and `IsSuperAgent`).
       - Pass `CurrentMachineID: existingAgent.MachineID`, `MachineID: selectedMachine.ID`, `Runtime: targetRuntime`.
       - In `oauth_bootstrap_provisioner.go` (`UpdateUserHostAttachedAgent`): only call `TransferAgentForUser` when `targetMachineID != "" && strings.TrimSpace(current.MachineID) != targetMachineID`, and only pass `Runtime: &runtimeName` to `UpdateAgentForUser` when `runtimeName != "" && runtimeName != current.Runtime`.
   - When `grant.AgentID == ""`: keep exact existing browser OAuth behavior.

### 3.5 Web Agent Access Token API (`internal/agent/api/web/` & `internal/agent/api/dto/`)

- DTOs in `internal/agent/api/dto/access_tokens.go`:
  - `CreateAgentAccessTokenRequest`: `Label string`, `ExpiresInDays int` (optional, default 30, range 1..365).
  - `AgentAccessTokenView`: `ID, AgentID, WorkspaceID, Label, Status, CreatedAt, ExpiresAt, RevokedAt`.
  - `CreateAgentAccessTokenResponse`: `Token string`, `Item AgentAccessTokenView`.
  - `ListAgentAccessTokensResponse`: `Items []AgentAccessTokenView`.
- Handlers in `internal/agent/api/web/api_access_tokens.go` mounted under `/v1/workspaces/:workspaceId` in `internal/agent/api/web/routes.go`:
  - `GET /agents/:agentId/access-tokens`
  - `POST /agents/:agentId/access-tokens`
  - `DELETE /agents/:agentId/access-tokens/:grantId`
- Resource URL derived from `PublicBaseURL + "/api/v1/auth/oauth/bootstrap"` (matching `ExternalOAuthService.BootstrapResource()`).

### 3.6 Loop Web UI & 4-Locale i18n

1. **API client** (`web/src/platform/api/machines-agents.ts` or dedicated helper under `web/src/platform/api/agents/`):
   - `listAgentAccessTokens(workspaceId, agentId)`
   - `createAgentAccessToken(workspaceId, agentId, { label, expiresInDays })`
   - `revokeAgentAccessToken(workspaceId, agentId, grantId)`
2. **Agent Settings (`web/src/domains/agents/settings/access-tokens-section.tsx` + `settings-panel.tsx`)**:
   - Mount `AgentAccessTokensSection` inside `SettingsPanel` when `canManageAgent && !(agent.fleetId ?? "").trim() && (!agent.ownerUserId || viewerId === agent.ownerUserId)`.
   - When `agent.runtime === "external-agent"`, hide `ModelSettingsForm` so **Access Tokens** appears first right below `AgentIdentitySection`.
   - Include a concise subtitle explaining what Access Tokens do, a bordered list of tokens (`label`, `status` badge, created/expiry date, revoke button with `ConfirmDialog`), `<form>` submit on Enter, placeholder + optional label (defaulting to localized `"Default token"` / `"默认令牌"` for 1-click minting), visibly labeled expiry selector (7 / 30 / 90 / 365 days), and a one-time display box with both **Copy token** and **Copy CLI command** (`loop auth login --server-url <origin> --access-token <token>`) plus a concise DSH hint.
3. **Create Agent Modal (`web/src/domains/agents/creation/create-agent-modal.tsx`, `machine-runtime-fields.tsx`, `create-agent-modal-model.ts`)**:
   - Add an "External Connection / 外部接入" run-location option alongside online Machines and Managed Fleets (`runtimeTargetExternalValue = "external"`).
   - When 0 online hosts exist, render a direct one-click **"Use External Connection / 使用外部接入"** action button right inside the top `Notice` alongside **Add Machine** so users never have to hunt inside a collapsed accordion.
   - Localize `runtime_external-agent` in `agentOptions.json` across all 4 locales and display localized `use_local_settings` in `settingsSummary` (no raw `host-default` / `external-agent` strings).
   - After creating an External Agent, navigate to `/agents/:agentId?settings=1` so the docked Agent Settings pane opens automatically with **Access Tokens** ready to create/copy.
4. **Complete i18n across all 4 locales**:
   - `web/src/platform/i18n/locales/{en,ja,zh-CN,zh-TW}/workspace/{agent,agentOptions,createAgent}.json`

### 3.7 Loop Daemon & CLI (`desktop/`)

1. **`POST /api/local/v1/auth/login` (`desktop/internal/wire/gateway/local_auth.go`)**:
   - Add `AccessToken string` (`json:"accessToken"`) to `localLoginRequest`.
   - When `AccessToken == ""`: existing browser OAuth PKCE flow unchanged.
   - When `AccessToken != ""`:
     - Validate `req.Runtime` via `runtimecatalog.IsHostAttachedRuntime` only if non-empty; when empty, keep `runtimeName = ""` so Server preserves the Agent's configured runtime.
     - Do not open loopback listener or browser.
     - Call `fetchBootstrapContext(ctx, serverURL, accessToken, runtimeName)`.
     - If `req.ExistingMachineID == ""` and `m.servers != nil`:
       - First check enabled non-fleet entries in `m.servers.All()` matching `(serverURL, bootstrapCtx.WorkspaceID)` whose `MachineID` exists in `bootstrapCtx.Machines`; if found, reuse that `MachineID`.
       - Otherwise, when `req.HostSource != "dsh"` and an enabled non-fleet entry in `m.servers.All()` already matches `(serverURL, bootstrapCtx.WorkspaceID)` with non-empty `MachineID` + `APIKey` (e.g. Loop Desktop or a shared headless VM daemon), pass both `existingMachineId` and `existingMachineApiKey` to `POST /api/v1/auth/oauth/bootstrap` so the newly authorized Agent attaches seamlessly without disconnecting existing Agents on that daemon.
     - Call `bootstrapWorkspace` → `exchangeConnectToken` → `upsertMachineConnection`.
     - Record completed `localLoginView` (`phase: "connected"`, `binding`) in `m.flows[loginID]` and return `200 OK` synchronously.
     - Map upstream `401`/`403` cleanly to HTTP `401`/`403` (not opaque 500) without echoing the raw token.
2. **`loop auth login` (`desktop/internal/cmd/auth.go`)**:
   - Preserve `--api-key` unchanged.
   - Add `--access-token`, `--access-token-stdin`, `LOOP_ACCESS_TOKEN` env fallback, `--runtime`, `--machine-name`, `--existing-machine-id` (mutually exclusive with `--api-key`).
   - If local daemon is healthy and advertises `local-http-api`, call `POST /api/local/v1/auth/login`; otherwise run bootstrap + `exchangeMachineConnectToken` + `upsertLoopAuth` directly via operator, printing Server, Workspace, Machine, and Agent details.

### 3.8 Canonical Loop Specs

- Update `specs/identity/external-oauth-bootstrap.md` and `specs/architecture/host-attached-runtimes.md` with the Agent-bound Access Token contract.

---

## 4. Detailed Specification — `loop-dsh` Repository

Worktree: `/Users/flow/workspace/github/loop-dsh-agent-access-token` (branch `feat/agent-access-token`, based on `origin/main`).

### 4.1 `oauth-bootstrap.ts` & `service.ts`

1. Add `accessToken?: string` to `LoginAndBootstrapOptions`.
2. When `accessToken?.trim()` is provided:
   - Never open browser or bind `startLoopbackCallbackServer`.
   - Honor `connectionGeneration` / `AbortSignal` / `configChanged` fences identically to OAuth login.
   - If running daemon supports `local-http-api`: call `POST /api/local/v1/auth/login` with `{ serverUrl, accessToken, runtime: "deepseek-harness", machineName, existingMachineId: options.existingMachineId, workDir, hostSource: "dsh" }` — omitting `savedBinding.machineId` unless explicitly passed via `options.existingMachineId`, so switching from a prior Browser OAuth unscoped Machine to an Agent Access Token lets the daemon match scoped machines via `bootstrap/context` cleanly. Handle immediate `phase === "connected"` response without waiting for polling.
   - Fallback (when daemon is not yet running): call `GET /api/v1/auth/oauth/bootstrap/context?os=...&arch=...&runtime=deepseek-harness` and `POST /api/v1/auth/oauth/bootstrap` (`runtime: "deepseek-harness"`, omitting `agentName` and `isSuperAgent` unless explicitly passed) with `Authorization: Bearer ${accessToken}`, then `daemonManager.connectMachine(...)`.
   - **Never persist plaintext `accessToken` in `config-v3.json`**. Set `oauth: { pageSessionSupported: false }` (or clear previous OAuth refresh/page ticket state cleanly) while saving `binding`, `lastBinding`, `enabled: true`.

### 4.2 `cli.ts`

- Add `--access-token <token>` and `--access-token-stdin` flags to `loop-dsh login`.
- Do **not** read ambient env vars implicitly during `loop-dsh login` without an explicit flag so existing browser OAuth CLI tests cannot be hijacked.

### 4.3 `connection-ui.ts` & `client.ts`

- Add `login-with-token` RPC endpoint in `ConnectionUiController` (`{ serverUrl?, accessToken }`), enforcing owner-only principal, `mutate("login", ...)`, non-empty token validation, and never echoing `accessToken` in `ConnectionView` or errors.
- In `LoopPanel` (`client.ts`), preserve primary browser **Sign in to Loop** flow untouched. Add a secondary disclosure/toggle (**Use Access Token** / **使用访问令牌连接**) inside `showServerForm` with controlled open state (so a failed token login keeps the disclosure expanded rather than collapsing shut), `placeholder="loop_at_..."` password input, helper text pointing to Loop Agent Settings → Access Tokens, localized error rendering across status polls, and a connect button, with complete `en` and `zh` locale entries.

### 4.4 Specs & Docs

- Update `specs/architecture/daemon-runtime-protocol.md`, `specs/product/README.md`, and `docs/external-integration-api.html` (including curl and Python examples for 1-step `POST /api/local/v1/auth/login` with `accessToken`).

---

## 5. Verification & Regression Matrix

### 5.1 `loop` Worktree Verification
1. `bash guardrails/storage/tidb-migration-history.sh`
2. `make check-import-aliases check-agent-goimports check-agent-drivercontract check-iam-grants-dml check-domain-layout`
3. Go unit & integration tests:
   - `go test ./internal/agent/oauth/... ./internal/agent/store/... ./internal/agent/api/web/... ./internal/connector/store/... ./internal/server/identity/api/auth/... ./internal/server/router/...`
   - `(cd desktop && go test ./internal/wire/gateway/... ./internal/cmd/...)`
4. Web typecheck & `node:test` DOM tests (`tsx --tsconfig tsconfig.app.json --test`):
   - Typecheck in `web/`
   - DOM tests (`access-tokens.dom.test.tsx`, `settings-panel.super-agent.dom.test.tsx`, `create-agent-modal.dom.test.tsx`) and 4-locale i18n checks without adding external test runner dependencies.
5. Build standalone headless `loop` binary:
   - `(cd desktop && go build -o /tmp/loop-headless-agent-token ./cmd/loop)`

### 5.2 `loop-dsh` Worktree & Cross-Repo Regression Verification
1. `npm run check`
2. `npm test` (full unit + mock bridge + script tests, plus new Access Token tests covering CLI, daemon `local-http-api`, direct fallback, UI RPC, UI panel, `401/403` failure, cancellation fence, zero token persistence, and zero regression on browser OAuth / page consent / sync privacy / echo fencing).
3. Real-daemon integration E2E against the compiled `loop` worktree binary:
   - `LOOP_HEADLESS_BIN=/tmp/loop-headless-agent-token npm test`
4. Cross-repo smoke test exercising the newly compiled `/tmp/loop-headless-agent-token` daemon's `POST /api/local/v1/auth/login` with `accessToken` + `loop-dsh` attachment end-to-end.
