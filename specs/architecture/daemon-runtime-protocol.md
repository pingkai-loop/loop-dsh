# OAuth Bootstrap & Daemon Runtime Bridge Protocol

> Canonical path: `specs/architecture/daemon-runtime-protocol.md`
> Status: living-spec
> Scope: wire contracts between external host plugins (`@pingkai/loop-dsh` and custom integrations), Loop Server (`/api/v1/auth/oauth/*`), and local `loop daemon` (`/api/local/v1/runtimes/:runtime/*` and legacy `/api/internal/runtimes/deepseek-harness/*`).

Server and daemon behavior is owned by the upstream Loop specs listed in [SPECS.md](../../SPECS.md). This document specifies the plugin's use of those contracts; it does not define a parallel business API. See [product setup and lifecycle](../product/README.md) for user-facing operations.

The in-progress [source-session association and replies contract](source-session-association.md)
extends bindings with future-only Task/Project sharing and exact original-session
reply routing. It preserves the existing daemon ownership and echo boundaries.

## 1. Server OAuth 2.1 + PKCE Bootstrap

`oauth-bootstrap.ts` uses public-client OAuth with mandatory S256 PKCE against `loopServerUrl`:

1. `POST /api/v1/auth/oauth/register` registers a numeric loopback callback (`http://127.0.0.1:<ephemeralPort>/oauth/callback`), `token_endpoint_auth_method: "none"`, `grant_types: ["authorization_code", "refresh_token"]`, and `response_types: ["code"]`.
2. Browser authorization at `/api/v1/auth/oauth/authorize` requests `scope = "loop.machine.bootstrap offline_access"`, `resource = "<serverUrl>/api/v1/auth/oauth/bootstrap"`, S256 `code_challenge`, and random `state`.
3. `POST /api/v1/auth/oauth/token` sends form fields `grant_type=authorization_code`, `client_id`, `code`, `redirect_uri`, `code_verifier`, and `resource`. The plugin persists `clientId`, `grantId`, and rotated `refreshToken` in restricted `config-v3.json`; access tokens stay in memory for bootstrap calls.
4. `GET /api/v1/auth/oauth/bootstrap/context` (optional `?runtime=` query parameter, validated via `IsHostAttachedRuntime` and defaulting to `deepseek-harness`) returns authorized workspace context, reusable owned Machines and Agents for that host-attached runtime, and `daemonArtifact` metadata (`version`, download URL, SHA-256).
5. `POST /api/v1/auth/oauth/bootstrap` accepts optional `runtime` (validated via `IsHostAttachedRuntime`, defaulting to `deepseek-harness` and rejecting built-in runtimes), creates or reuses the Machine and Agent, returning the one-time `connectToken` for `loop connect`. Native `isSuperAgent` and session-mode rules remain Server-owned. Reconnecting must preserve an existing Agent's model binding and session mode; Super Agent requires `sessionMode=agent`.

These tokens do not authorize workspace, message, Task, knowledge, or MCP calls from the plugin. `POST /api/v1/auth/oauth/revoke` revokes the login grant; it does not remove the daemon's Machine credentials. Pending login results must not restore a binding after disconnect, cancel, or a server change.

### Agent-scoped Access Token bootstrap

An owner can create a token in **Loop Web → Agent Settings → Access Tokens**. Its `loop.machine.bootstrap` scope binds one Agent, workspace and authorizing owner. Agent Settings controls the Agent's identity and Super Agent privileges.

1. With a running private daemon advertising `local-http-api`, DSH sends one `POST /api/local/v1/auth/login` to the numeric loopback receipt URL with `X-Loop-Control-Token` and no `Origin`. The JSON contains `serverUrl`, `accessToken`, `runtime: "deepseek-harness"`, `machineName`, optional `existingMachineId` and `workDir`, `clientName: "Loop for DeepSeek Harness"` and `hostSource: "dsh"`. HTTP 200 with `phase: "connected"` and `binding` completes login synchronously. No callback, browser or polling is needed.
2. Without a running daemon advertising that API, DSH sends the token as a Bearer credential to `GET /api/v1/auth/oauth/bootstrap/context?os=…&arch=…&runtime=deepseek-harness` and `POST /api/v1/auth/oauth/bootstrap`. It supplies the DSH runtime and Machine selection. It omits Agent overrides by default. The daemon consumes the returned one-time Machine connect token.
3. Both paths fence pending work against cancellation and connection-generation changes. A successful login saves the binding and clears previous browser OAuth and page-session credentials. The Agent token stays in memory. A rejected token ends the attempt, including on HTTP 401 or 403.

Runtime traffic continues through the daemon. Revoking an Access Token in Agent Settings prevents subsequent bootstrap with it. An already-connected Machine retains its own credential lifecycle.

## 2. Daemon Discovery and Local Authorization

`daemon-manager.ts` reads `<loopConfigDir>/run/daemon.json`, accepting receipt fields `instance_id` / `instanceId`, `pid`, `baseURL` (with `base_url` / `baseUrl` compatibility), and `control_token` / `controlToken`.

Every runtime HTTP or WebSocket request MUST:

- Use the receipt's numeric loopback `baseUrl`, such as `http://127.0.0.1:<port>`.
- Send `X-Loop-Control-Token: <controlToken>`.
- Omit `Origin`; the daemon rejects browser-origin requests to this internal control surface.

Receipt/control credentials stay in the host process. DSH Settings communicates through the authenticated DSH connection RPC, not directly with this daemon endpoint. Status output and browser responses omit the control token and OAuth refresh token.

## 3. Runtime Attachment and Multiplexing

`GET /api/local/v1/runtimes/:runtime/attach` (plus legacy alias `GET /api/internal/runtimes/deepseek-harness/attach`) upgrades to WebSocket; HTTP+SSE clients use `POST /api/local/v1/runtimes/:runtime/attachments` and `/events`. Built-in `:runtime` values (`codex`, `claude`, `builtin`, `opencode`, `loop-harness`, etc.) are rejected with `400 Bad Request`; daemon maintains isolated per-runtime bridges in `HostBridgeRegistry`. This socket carries JSON frames; JSON-RPC 2.0 lives inside each stream's `envelope`.

1. Plugin sends `host.hello` with `protocolVersion: 1`, `hostVersion`, optional `hostHome` (or legacy `dshHome` alias), a `capabilities` array, and `localTurnSync:{serverUrl, workspaceId, agentId, ownerMemberId, localOnlySessions}`. The last field is the current attachment's authorization and privacy snapshot; the session list contains host session IDs, not Loop scopes. `ownerMemberId` is copied only from OAuth bootstrap binding metadata. It freezes the expected owner for private and associated message writes; it is not a client-selected permission principal. Old pending records without an attested owner fail closed instead of guessing a later owner.
2. Daemon validates the required capabilities and responds with `host.welcome`, `protocolVersion`, `daemonInstanceId`, and `runtime`.
3. Daemon opens a stream with `{type:"session.open", streamId, agentId, loopScopeKey, sessionId}`.
4. Both sides exchange `{type:"session.rpc", streamId, envelope:{jsonrpc:"2.0", ...}}` for that stream.
5. Host `session.close` and daemon `session.eof` close one stream. After disposing its scoped tools, a previously admitted, still-live local root session reuses `sessions/attach` to recover when the shared connection remains active, including native Process retirement after configuration changes. The existing bounded admission/reconciliation and identity checks apply; closed host sessions and stopped/changed connections do not recover through this event. Socket loss closes its streams; the host reconnects using a freshly discovered receipt. A stale socket must not close or overwrite a newer attachment.

After welcome, the plugin uses the existing `{type:"ping"}` / `{type:"pong"}` round trip to check transport liveness. It keeps at most one pending probe, checks every 10 seconds, and closes a socket whose probe has not completed within 30 seconds. Other inbound RPC frames do not renew that deadline. Monotonic time avoids wall-clock adjustment errors; backpressure above 1 MiB prevents another ping from being queued and remains subject to the same deadline. Stop, replacement, error, and close dispose that socket's timer. Recovery uses the existing disconnect/reconnect lifecycle; heartbeat frames never create a DSH turn.

The required capability names are `session.open`, `session.prompt.idempotent`, `session.input-status`, `session.input-surfaced`, `session.cancel`, `session.interrupt`, `session.event`, `session.status`, and `subagent.lifecycle`.

### 3.1 Stream Initialization and Session Open

Daemon first requests `initialize`:

```json
{
  "jsonrpc": "2.0", "id": 1, "method": "initialize",
  "params": {
    "protocolVersion": 1,
    "capabilities": {"required": ["session.open", "session.prompt.idempotent"]},
    "cwd": "/absolute/session/workdir",
    "provider": "host-default", "model": "host-default",
    "agentId": "agt_example", "loopScopeKey": "agt_example",
    "loopEnv": {},
    "baseInstructions": "...", "developerInstructions": "..."
  }
}
```

The illustrated `required` array is abbreviated; the daemon sends its full required set. Optional `reasoningEffort`, `hostSessionOnly`, and the real scoped `loopEnv` are supplied by the daemon. `cwd` is the wire field; `workDir` is the plugin adapter's internal name. `loopEnv` can carry Exec, MCP, and model-bridge capabilities; do not log it or merge it into process-global environment variables.

Plugin returns:

```json
{
  "protocolVersion": 1,
  "capabilities": {"supported": ["session.open", "session.prompt.idempotent", "session.input-status", "session.input-surfaced", "session.cancel", "session.interrupt", "session.event", "session.status", "subagent.lifecycle"]},
  "serverInfo": {"name": "loop-dsh", "version": "<plugin-version>"}
}
```

Daemon then requests `session/open` with `{sessionId, mode}`, where `mode` is `create` or `resume`. The plugin returns the same `{sessionId, mode}`, creates/resumes that exact DSH session ID through public host services, and begins continuous observation. Provider, model, instructions and tool credentials came from `initialize`; they are not extra `session/open` wire parameters.

An attached runtime may inherit the host's default model; a managed DSH payload still requires an explicit provider. Per-session instructions, model binding, MCP and `loop_exec` are installed in the session's Cordis context. One session must not replace another session's provider or credentials.

The DSH `loop_exec` tool accepts literal `argv` and an optional JSON object `input`. The preferred action form is `{argv:["workspace","list"],input:{kind:"humans"}}`: with `input`, `argv` must contain exactly the native group and action, and the bridge serializes the object once as the final native CLI argument. Do not also include JSON or schema flags in that array. Without `input`, existing literal arguments remain supported, including a final JSON string or `--input-schema`. The tool supplies its session credentials only to the child process, never to global `process.env`; it supports no shell syntax or stdin. Check `exitCode` before treating `stdout` as a successful result. This input convenience does not add native Exec actions or change server authorization.

The session guidance explains capability ownership and composition, not a fixed workflow. Native groups, actions and schemas are discoverable through `loop_exec` when needed; known interfaces do not require repeated discovery. Similarly named DSH scheduling, task or coordination tools manage separate host objects, so a host not-found result is not evidence that a Loop object is absent. Shared channel threads are a common fit for multi-Agent discussion, while Loop Tasks are a common fit for a defined assignment, owner, progress and delivery record. These are recommendations with reasons, not mandatory routing rules. Explain information the available interfaces cannot establish rather than inferring another principal's access. The Agent remains free to plan and combine supported capabilities; Loop owns authorization, and the plugin adds neither a local permission filter nor a business action whitelist.

The guidance also distinguishes local DSH waiting from Loop delivery: `wait_agent` observes local delegates, whereas incoming Loop replies enter the DSH inbox and are processed after the current turn finishes. Ending a turn after arranging asynchronous receipt allows those replies to run; Loop read APIs remain available for current status and results. This explanation does not filter tools or change the host's scheduling semantics.

### 3.2 Input Delivery, Cancellation, and Recovery

| Method | Parameters | Result / behavior |
| --- | --- | --- |
| `session/prompt` | `{sessionId, clientInputId, contentBlocks:[{type:"text", text}]}` | `{sessionId, clientInputId, messageId}` after the host's durable inbox is flushed. Busy sessions accept queued inputs; model execution continues asynchronously. |
| `session/interrupt` | Same input fields as prompt | Interrupts the running turn while retaining other inbox work, promotes the new input, and acknowledges durable acceptance. |
| `session/cancel` | `{sessionId, keepInbox}` | Returns the same fields after cancellation settles. `keepInbox:true` preserves pending inputs for resume. |
| `session/input-status` | `{sessionId, clientInputId}` | Returns identity fields and the durable status below. |
| `shutdown` | `{}` | Disposes this stream's session resources, returns `{}`, then sends `session.close` on the same attachment. The daemon joins stream EOF; other streams stay attached. A replacement attachment must not receive the old stream's shutdown completion. |

`clientInputId` identifies one logical input across retries and reconnects. Replaying the same input reuses its `messageId`; the plugin must not run the model again for an already accepted identical input. The DSH inbox and transcript are the persistence authority; plugin memory is not a substitute for restart recovery.

| Status | Required result fields | Meaning |
| --- | --- | --- |
| `absent` | No `messageId` or `outcome` | No durable input record exists. |
| `queued` | `messageId`, no `outcome` | Persisted in the inbox, not yet surfaced in transcript. |
| `surfaced` | `messageId`, no `outcome` | Persisted as a user message in transcript, no terminal outcome yet. |
| `terminal` | `messageId`, `outcome` | `{kind:"canceled"}` means canceled before surfacing; `{kind:"turn", reason:{kind:...}}` records the surfaced turn outcome. |

Turn outcome kinds include `completed`, `aborted`, `interrupted`, `error`, `blocked`, and `max-tokens`. Acceptance, surfacing, turn completion, and canonical Loop reply delivery are different facts. A prompt RPC result does not mean inference finished or a visible Loop reply was posted.

### 3.3 Notifications

Notifications are sent inside the stream's `session.rpc` envelope:

- `session.input-surfaced`: `{sessionId, clientInputId, messageId, eventSeq}` after the transcript is flushed. `eventSeq` refers to the corresponding streamed user-message event.
- `session.status`: `{sessionId, status:"running"|"idle"}`. Host-created root sessions report their current status at admission and subsequent transitions, including in `local_only` mode. This content-free lifecycle signal prevents native idle retirement from removing tools during local execution; it does not authorize transcript upload or an inbound delivery. Errors are represented by terminal events, not an invented `status:"error"` value.
- `session.event`: `{sessionId, event:{type, seq, time, data}}`, with monotonically increasing stream event sequence. Events include `user/message`, assistant streaming/final messages, tool calls/results, and `turn/end` with a structured reason. Subagent lifecycle notifications preserve parent/child identity.

On resume, input-status is reconstructed from persistent inbox and transcript records. The daemon retains delivery ownership and performs replay/reconciliation; the plugin does not introduce a second delivery-journal database.

### 3.4 Host-Created Session Tool Admission

`POST /api/local/v1/runtimes/:runtime/sessions/attach` (and `/api/internal/runtimes/deepseek-harness/sessions/attach`) takes `{serverUrl, workspaceId, agentId, hostSessionId | dshSessionId, cwd}` (rejecting conflicting `hostSessionId` != `dshSessionId` with `400`). It uses the same numeric-loopback, control-token, no-Origin authorization as attachment. The daemon verifies the active Agent authority and installs native Exec/MCP capabilities through the existing stream initialization/open lifecycle. Success returns `{attached:true, hostSessionId, dshSessionId, loopScopeKey}` without raw credentials. `POST .../sessions/release` takes the same request fields and returns `attached:false` after releasing its authority; it does not delete the host session.

The daemon sends `initialize.hostSessionOnly:true` and `session/open` with `mode:resume`. The adapter must resolve the already-live session with its original ID and cwd; it must not create a substitute session. It preserves the host-selected model and does not submit a model prompt or stream local transcript text merely by attaching tools. A host-only stream rejects ordinary `session/prompt`; the explicit source-session reply exception is specified below. Local turn synchronization remains the single owner of local message projection and still honors `local_only`.

For an exact subscribed reply the authenticated daemon includes `sourceSessionReply:{scopeId,subscriptionGeneration}` on `session/prompt`, `session/input-status`, and `session/cancel`. The plugin checks current server/workspace/Agent identity and `synced` privacy again after asynchronous input discovery. Host-only interrupts are rejected. Only accepted input IDs with matching Agent and scope activate the reply observer. It never uploads unrelated inbox edits or local session metadata. Cancellation preserves private pending inputs and does not interrupt a private running turn. MCP HTTP configuration carries `X-Loop-Host-Session-ID` per host session; the daemon verifies this against the bearer Process and registered child lineage, not the header alone.

The plugin uses the public `agent.runMaintenance` gate on incoming local input to await admission before the host captures tools. Creation with pending input and reconnect with active work also await admission; merely loading idle history does not allocate authority. Failures have bounded retry and appear in status without disabling ordinary DSH chat. Subagents inherit the parent's existing scoped tool authority with their own cwd and do not mint independent daemon identities. The idle lifecycle below, session disposal and disconnect release these capabilities; a late admission response cannot revive a replaced connection.

## 4. Runtime Status and Bindings

### `GET /api/local/v1/runtimes/:runtime/status` (legacy `/api/internal/runtimes/deepseek-harness/status`)

Returns `{runtime, attached, activeStreams, daemonCapabilities:["host-session-admission", "durable-local-turns", "local-execution-epochs", "machine-connect-recovery", "source-session-routing"]}` and, when attached, `protocolVersion`, `hostVersion`, optional `hostHome`/`dshHome`, `capabilities`, and `attachedAt`. `localTurnSync:{pending, failed, lastError?}` reports daemon-owned upload queue counts and a safe diagnostic, never message content or credentials. `serverConnection:{serverUrl?,workspaceId?,state}` reports the selected native server connection as `connected`, `connecting`, `disconnected`, `revoked`, or `unknown`; local `attached:true` alone does not mean the Loop server is connected. It does **not** return `daemonInstanceId`; instance identity comes from the receipt or `host.welcome`. A healthy daemon with `attached:false` is still reusable.

### `POST /api/local/v1/runtimes/:runtime/sessions/turn` (legacy `/api/internal/runtimes/deepseek-harness/sessions/turn`)

Attests a live host turn without sending its text. Body: `{serverUrl,workspaceId,agentId,hostSessionId|dshSessionId,turnId,phase,parentHostSessionId?|parentDshSessionId?,ancestorHostSessionIds?|ancestorDshSessionIds?,executionId?}` (mismatched alias pairs fail with `400`). `turnId` is the decimal public turn number; `phase` is `start` or `end`. For descendants, the plugin derives the complete, non-repeating `[root,...,directParent]` ancestry from public session headers, bounded to 16 ancestors. The daemon verifies the root's current Process/authorization; idle ancestors need no invented turn.

`start` returns `{executionId}`. Repeated starts renew the same live turn's two-minute lease; after expiry a new opaque identity is minted. The plugin awaits start at public `agent/pre-step`, renews every 30 seconds only while the turn lives, and renews before each `loop_exec`. Each call passes only its own execution identity through the private child environment `LOOP_EXEC_EXECUTION_ID`, which native Exec forwards as `X-Loop-Execution-ID`. Parent and child executions remain distinct even when they share the parent Agent authorization. Native initialization supplies the Process's server/workspace identity; the plugin does not guess it from the currently selected workspace.

`end` must match both `turnId` and `executionId`; a late old end cannot clear a replacement. Completion, cancellation, scope disposal, attachment loss and native revocation release these capabilities. A canceled start is allowed to receive its bounded ACK so the host can immediately end it. A genuinely lost ACK is bounded by the native lease; it is not claimed to be immediately revoked. A failed refresh clears the local execution identity. Ordinary local chat can continue, while KB operations requiring an active execution fail closed. This metadata path also applies to `local_only` and never fabricates a Human message.

### `GET /api/local/v1/runtimes/:runtime/bindings` (legacy `/api/internal/runtimes/deepseek-harness/bindings`)

Optional `agentId` and `hostSessionId` (or `dshSessionId`) queries filter bindings (mismatched pairs fail with `400`). Returns `{bindings:[...]}` persisted per runtime in `<loopConfigDir>/runtimes/<runtime>-bindings.json`. Before admitting, listing for sharing, or locally syncing a restored host session, the plugin reads all bindings for that host session ID, without filtering away another Agent's ownership. Existing native/foreign bindings and live native runtime context cannot be adopted as a new local root after plugin replacement.

### `POST /api/local/v1/runtimes/:runtime/sessions/title` (legacy `/api/internal/runtimes/deepseek-harness/sessions/title`)

Synchronizes a local root's asynchronous title after its normal first-message receipt has bound a canonical Loop thread. Uses the same numeric loopback receipt, control token, no-Origin policy and attached host identity as other host control operations. Body: `{serverUrl, workspaceId, agentId, expectedOwnerMemberId, hostSessionId | dshSessionId, scopeId, title, sourceSequence}`. `sourceSequence` is the safe nonnegative integer sequence of the durable host `session/title` event, not the message sequence or a timestamp. The daemon checks the current attachment, source binding, pinned owner and privacy fence before forwarding through its existing Agent API client. No Process, execution lease or model turn is created to rename a conversation.

The plugin observes automatic and explicit title events, coalesces pending revisions and retries temporary failures. Loaded sessions replay their current title on attachment/reconnect; later-loaded sessions reconcile when created. The durable DSH title remains the recovery source, not a new plugin delivery journal. The first message owns conversation creation; a title never creates a second conversation. Incoming Loop sessions, `local_only` copies and future-only Task/Project associations are not renamed. Loop checks current authority and original source provenance, accepts only a newer title sequence, and updates existing message metadata and IM projections without rewriting the opener's text or author. The response is `{synced:true}`; a privacy fence may return `{synced:false}`. Missing binding/attachment returns 409 and may be retried. Because title sync is best-effort display metadata, permanent server rejections (4xx, e.g. archived/deleted threads, revoked channel access, non-host-owned scopes, or older servers) drop that pending title and log a warning without degrading global Loop connection status or message delivery status. Per-session message sync errors are exposed separately on `syncError` rather than `connectionError`.

### `POST /api/local/v1/runtimes/:runtime/bindings` (legacy `/api/internal/runtimes/deepseek-harness/bindings`)

Requires `agentId` and either `hostSessionId` or `dshSessionId` (both must match if provided); accepts optional `loopScopeKey`, `scopeId`, `target`, `title`, `cwd`, and `syncMode` (`synced` or `local_only`). Returns `{binding:{agentId, loopScopeKey, hostSessionId, dshSessionId, syncMode, updatedAt, ...}}`, including `cwd` when known. The write method is `POST`, not `PUT`. `cwd` must be the absolute original host directory; the same host session cannot silently move to another directory.

The daemon owns durable `(agentId, loopScopeKey) ↔ dshSessionId` mappings. Local admission uses the native `session.Key` encoding with the Agent ID, empty channel, DSH session ID as conversation key, and `host` kind; the older `<agentId>:host-session:<dshSessionId>` remains recognizable. Updating an existing session without a key preserves its key and directory. Merely projecting local messages into a Loop DM must not replace the Agent's native main-session binding or redirect inbound work to the newest local session. Selection of native conversation/Agent/Task scope remains daemon-owned. A session title is display text, not a routing identifier.

Resume prefers an exact `loopScopeKey`. A conversation `scopeId` can be adopted only when it resolves to one unambiguous synchronized DSH session; multiple candidates must not be guessed. Agent-wide execution uses only its explicit main-root binding. Synchronizing an arbitrary local session does not promise that subsequent Loop DM input will remotely control that particular local session.

## 5. Local Turn Synchronization

Loaded local history does not retain a native Process indefinitely. The plugin uses the synchronous public `agent/inbox/inserted` notification to claim `agent.runMaintenance` before the host wakes a model turn; maintenance joins any previous release and awaits native admission before tool capture. Creation with pending input and reconnect with active work still await admission. When the root and all its live subagent descendants are idle with no pending input, the plugin releases the existing host session through `sessions/release`. Persistent bindings, source-reply subscriptions, working directories and transcripts remain intact. A later local input readmits the same root; an incoming Loop reply uses the existing daemon reply-recovery path. This lifecycle does not change native authorization capacity, business permissions, or other Runtime drivers.

`POST /api/local/v1/runtimes/:runtime/local-turns` (and `/api/internal/runtimes/deepseek-harness/local-turns`) accepts `{serverUrl, workspaceId, agentId, hostSessionId | dshSessionId, target, role, content, clientMessageId}` and optional `title`, `cwd`, `syncMode`, `retry`. Role is `user` or `assistant`. The plugin supplies the original `session.header.cwd`, uses stable host message IDs for idempotency and preserves order within a local session. The daemon rejects mismatched alias pairs, or a relative/conflicting directory, and restores the stored directory when resuming that host session.

The destination must be fixed before enqueue. Use the existing binding's target or `dm:@<ownerMemberId>`; `ownerMemberId` comes from OAuth bootstrap context's `memberId`, while `binding.memberId` identifies the Agent and must not be substituted. Server/workspace/Agent identity, target and content are persisted together in the daemon's shared journal. Reusing one `clientMessageId` with changed content or destination is rejected.

- Loop-dispatched user inputs carry `source.kind="loop-runtime"`; the local listener excludes those turns and their assistant replies from upload. A local steering message inside that still-running Loop-owned turn does not open a second mirror to the owner's DM; the next ordinary local turn remains independently synchronizable.
- Disabled configuration and `local_only` sessions stop in the plugin before sending content to the daemon. Privacy and binding are rechecked after asynchronous discovery. Selecting `local_only` persists even when the daemon is unavailable.
- Binding updates persist the local privacy choice once, before asynchronous discovery. Within one plugin client, updates for the same DSH session finish in order; other sessions remain independent, and a failed update does not block later explicit choices. Before sending, the plugin rejects a superseded privacy choice or changed connection identity. This in-flight ordering is not a durable delivery queue or a cross-process lock; the daemon retains ownership of durable bindings and delivery fences.
- A delayed `local-turns` request with `syncMode:synced` cannot override an existing daemon binding's `local_only`. Re-enabling synchronization requires an explicit binding update.
- Local `synced` user/final assistant messages are forwarded through this endpoint. DSH emits `assistant/message` for each model step, so the plugin retains only the last text-only candidate and publishes it after `turn/end` reports `reason.kind="completed"`. Tool-step commentary, interrupted prefixes, reasoning and failed or cancelled turns are not final replies. The candidate retains its original identity, source sequence and association generation; privacy and ownership fences still apply at upload.
- The daemon forwards to the Server's standard runtime host-session endpoint. Server applies `OriginAgentFenceID=agentId`, preventing the originating Agent from waking itself while preserving normal teammate mentions.

A durable enqueue returns HTTP **202** with `{synced:false, queued:true, syncMode:"synced", binding}` after the journal write is flushed. This confirms local retention, not delivery. After Server acceptance, replay returns HTTP **200** with `synced:true`, `queued:false`, `replayed:true`, `messageId`, `target`, `scopeId`, `seq`, and `binding`. Canonical message readback is the delivery proof. Privacy suppression returns HTTP 200 with `synced:false` and `syncMode:"local_only"`, without queueing content.

The daemon waits for a fresh host attachment with matching identity/privacy before draining restored records. Detach stops replay. Network failures, 5xx and 429 retry with backoff; terminal authorization/parameter failures remain visible and retain their unsent content. The same unchanged request with `retry:true` explicitly retries a failed record. Choosing `local_only` cancels matching in-flight work and discards unsent content; it cannot recall messages already accepted by Server. A late result cannot reactivate a private binding.

When resolving a workspace channel, the daemon retries channel membership conflicts with backoff. An older status-only 409 can resume automatically only for an unbound opening message in the same synced workspace with the same owner. Message-write conflicts still require explicit retry. Recovery preserves message IDs and per-session order.

The queue is daemon-owned; the plugin does not create a second upload database. Bounded retention is 512 pending/failed records, 8 MiB total and 256 KiB per record; reaching a limit reports an error and preserves existing unsent data. A local transcript is not delivery proof, and changing back to `synced` does not automatically upload previously private history. For released clients that omit both destination identity fields, the daemon retains the older synchronous forwarding response; new plugins also accept that older daemon response.

Daemon capabilities are native executable metadata, separate from the attached host's `capabilities`. The same array is available from `loop --version -f json` before startup. The plugin requires `host-session-admission`, `durable-local-turns`, `local-execution-epochs`, `machine-connect-recovery`, and `source-session-routing`, rejects a live missing/invalid/older status response without spawning another instance, and delegates upgrades to the native CLI. A packaged update uses a SHA-256-verified temporary helper and local archive; native upgrade retains instance/owner checks, rollback and health ownership.

## 6. Conversation locations and progressive discovery

New clients require daemon capabilities `host-resource-catalog` and
`host-conversation-mapping` alongside the existing admission/queue capabilities.
These do not change the required session-stream handshake.

### Local destination

`/local-turns` accepts optional `conversation` alongside the durable identity,
mutually exclusive with an explicit `target` on that primary write:

- `{}` opens a standalone Loop conversation through the existing composer. Its
  hidden carrier is not a visible channel.
- `{hostWorkspace:{id,name}}` opens a topic for a registered, non-default DSH
  workspace. The public registry ID is stable; the name is an initial hint.
- `{scopeId}` continues the retained conversation. The server resolves its
  current target, authorizes it and fences writes by exact scope ID.

The current Loop workspace remains unchanged. The daemon resolves the first
workspace name through native Agent `/channels/create` with
`reuseAccessibleName:true` and its existing request receipt. Loop checks the
live owner: reuse a joined channel, join a joinable public channel, or create
a suffixed channel when the name is inaccessible. Transport/storage failures
are not treated as denied access. The plugin checks no business permission.

Existing daemon bindings retain `hostWorkspaceId`, `hostWorkspaceName`,
`channelId`, and `conversationOpeningId`. Initial names are frozen for receipt
replay; subsequent lookup uses IDs. The opening message key distinguishes a
lost opening ACK from a later turn. Queue ownership, Human/Agent authorship,
`local_only` and `loop-runtime` echo fencing remain unchanged. Omitting
`conversation` preserves released clients' private-DM behavior. An existing
confirmed Task/Project association still produces its separate future-only
projection in the same queue; that projection carries its association target
without the primary `conversation`.

### Incoming destination

The host may advertise `host.conversation.resolve`. For an unmapped channel (direct
`@mention`), thread, or DM, the daemon calls native Agent `/resolve-channel` with
`{purpose:"host_conversation",scopeId,expectedOwnerMemberId}`. The server returns
`{scopeId,scopeType,target,ownerMemberId,rootMessageId?,channelId?,channelName?,title?}`;
for direct channel scopes without a root message, `title` falls back to
`#<channelName>`, while hidden standalone carriers have no `channelId` in this
projection.

The existing opening marker retains `loop:<rootMessageId>` for a server-created
thread and `loop:channel:<scopeId>` for a Loop-mapped channel conversation. A
thread's opener lives on the parent and is delivered with child sequence zero;
only that exact server-confirmed opening ID may enter at watermark zero, while
channel messages enter at sequence `>= 1`. Exact `scopeId`-based
`purpose:"source_reply"` revalidation authorizes mapped channels through live
Super Agent and owner location resolution; target-based `follow_replies`
subscriptions remain strictly limited to `thread`, `task`, or `dm` targets and
retain their original watermark semantics. No message body is fabricated.

Over the authenticated attachment, `host.rpc` carries a JSON-RPC envelope with
method `conversation.resolve`, a unique ID, and parameters
`{serverUrl,workspaceId,agentId,ownerMemberId,scopeId,hostSessionId,dshSessionId,channelId?,channelName?,title?}`.
The correlated result is `{hostSessionId|dshSessionId,cwd,hostWorkspaceId?,hostWorkspaceName?}`
or a JSON-RPC error. It contains no transcript or credentials. The daemon bounds
the exchange to 30 seconds and discards replaced-attachment replies. The plugin
rechecks connection/privacy after asynchronous host operations.

Public DSH workspace/session APIs prepare the empty local session. Existing
workspace IDs win over names; initial name matching excludes the default and
workspaces linked elsewhere. New channel directories live under the default
workspace's parent at `loop/<server-and-workspace-hash>/<channel-hash>`, or under
`<dshHome>/workspaces/loop/…` without a default. Standalone conversations use the
default directory or an unregistered `<dshHome>/conversations` fallback, never
a placeholder workspace/channel. A deterministic session ID and existing
bindings make retries reuse the same session. Session creation supplies the
public `workspaceId` (not just `cwd`) when a registered destination exists, so
the host persists sidebar membership as well as the working directory. On
reconnection, existing bindings repair missing membership through the host's
header-validating `attachSession`; they do not create or wake sessions, recreate
removed workspaces, or move sessions already accounted for elsewhere.

The existing outbound delivery fence orders opening ACKs and incoming mapping.
The daemon then uses existing source-session reply reservation, admission,
Process and delivery receipts. There is no second execution pipeline; other
runtimes retain their behavior. A thread opener lives outside its reply
sequence, so mapped topics start at reply watermark zero. Explicit MCP
`follow_replies` keeps its accepted-message watermark semantics.

### Resource and tool discovery

Control-authenticated `/catalog` provides paged `agents` and `knowledge`
searches for the attached identity through native Agent APIs. DSH `@` and `/`
query this catalog when used. Selected references retain IDs and connection
namespace; the catalog is not preloaded into every model request.

The DSH prompt compiler preserves identity, role and workspace instructions
while replacing domain manuals with a compact discovery block. The plugin uses
the public MCP client's `toolLoading:"on-demand"`: only a loader and short
summaries appear initially; requested schemas load for the calling Agent.
`loop_exec` exposes live CLI help/schemas; `loop_guide` returns one optional
topic: `discovery`, `resources`, `collaboration`, `delivery`, or `errors`.
Reconnect and disposal use the host's existing tool generation lifecycle.
User/role instructions are not truncated and other runtimes' prompts are unchanged.
Persistent Team identity retains the current Agent's membership and duties,
while full Team rosters are discovered through native queries. Relevant incoming
Team context continues to follow the native delivery contract.

### Model catalog and selection

The `host-model-selection` daemon capability, required by the current plugin, adds `kind=models` to
the same control-authenticated catalog. Entries contain model/profile IDs,
display names, wire API and context/input metadata only. Hosted Chat Completions
entries also forward the existing MaaS `chatCompletionsCompatibilityProfile`.
The plugin maps that declared wire contract to public DSH provider compatibility
and reasoning settings; the local proxy URL is not an upstream-provider hint.
This metadata carries no credentials or permission decisions. The plugin registers
these with the public DSH provider service for model selection; this catalog
does not enter prompts. Personal profiles use the current Super Agent owner's
existing profile resolver; hosted options use existing MaaS catalog/admission.
Loop validates the live owner and Machine/Agent identity, including after
asynchronous resolution. The plugin supplies no owner, endpoint or upstream key.

The DSH-only Chat Completions route bridges the declared
`assistant_tool_call_content=non_null_string` representation when the host
serializes a tool-call-only assistant message with null or absent content. It
changes that empty body to an empty string after native authorization, preserving
tool calls, reasoning, other message content and opaque JSON values. Requests
remain bounded to 8 MiB. Undeclared models and other Runtime routes are unchanged;
the bridge does not insert dialogue or relax MaaS validation.

Local `/sessions/attach` accepts optional
`modelSelection:{modelProfileId?,model?}`. Omission preserves the retained
selection during native recovery; an explicit empty object selects the host
default. The existing binding journal retains IDs only. Daemon resolves the
selection through native Agent `/runtime/model-binding`, reuses its Process
model binding/forwarder, and uses the existing MaaS issuer for hosted models.
Credentials and custom provider headers remain in Daemon.

Provider requests use the fixed local
`/api/local/v1/runtimes/:runtime/models/v1` (and legacy `/api/internal/runtimes/deepseek-harness/models/v1`) wire routes. They require
the control token, current Process bearer, exact `X-Loop-Host-Session-ID`, and
`X-Loop-Model-Profile-ID` (empty for hosted models), `X-Loop-Model-ID`, and
`X-Loop-Model-Session-ID` (the requesting DSH session), with no Origin header.
The last ID distinguishes a root selection from a child borrowing its root's
Process authority; children do not overwrite the root's persisted selection.
The binding validates both model and profile; local control headers are removed
before forwarding. Another Session's bearer cannot select this binding.

Each model request resolves current server authorization before using the
Process-owned model binding. Changing a selection replaces model resources,
not the Process, runtime stream, Exec/MCP credentials, or delivery ownership.
In-flight requests retain their admitted immutable provider snapshot; replaced
MaaS resources are released when those requests finish. Process exit cancels
the model requests and releases its model resources. A cached provider key is
not a substitute for current server authorization.

Native resumed input keeps its dispatcher-owned stream. The plugin's local
admission helper must not acquire and release that stream simply because it
observes an inbox or maintenance idle notification. A local lease only owns
the stream it admitted; native delivery and Process retirement retain their
existing ownership.

## 7. Local execution epochs

`initialize.serverUrl` and `initialize.workspaceId` identify the actual native Process connection. They are not inferred from the plugin's currently selected Agent. Public host lifecycle hooks await `POST /api/local/v1/runtimes/:runtime/sessions/turn` (legacy `/api/internal/runtimes/deepseek-harness/sessions/turn`) before the step or Loop tool runs. Its strict JSON body is `{serverUrl, workspaceId, agentId, hostSessionId|dshSessionId, parentHostSessionId?|parentDshSessionId?, ancestorHostSessionIds?|ancestorDshSessionIds?, turnId, phase, executionId?}`. It accepts no transcript content and uses the same loopback control authentication and Origin rejection as attachment. `turnId` is the canonical decimal turn number; `phase` is `start` or `end`.

Start returns `{executionId}`: an opaque daemon-owned epoch under the exact current native Process authorization and host attachment. Repeated start for the same live turn renews a two-minute lease and returns the same ID. Starting the next turn, renewing after lease expiry, or reconnecting creates a fresh ID. End requires the matching turn and execution ID; a late end cannot clear a newer epoch. Ended turns cannot reopen. Process replacement, authorization revocation, and host detach invalidate all descendants. A genuinely lost start ACK can leave an otherwise unused epoch valid until its bounded lease expires; the host does not guess an ID to cancel it.

Each local child has its own epoch while inheriting only its parent's existing Loop scope and credentials. `ancestorDshSessionIds` is an optional root-to-direct-parent list of at most 16 unique IDs, built from public host session headers. The daemon verifies the root's current native stream and consistent ancestry. It can restore a running grandchild even if an ancestor is idle, without inventing an ancestor turn or creating an independent workspace Agent.

Only the per-call `loop_exec` child environment receives `LOOP_EXEC_EXECUTION_ID`; the native CLI sends it in `X-Loop-Execution-ID`. The daemon validates the ID against the authorized Agent and Process and supplies a stable DSH session scope to the existing KB receipt mechanisms. Without a selector, compatibility lookup succeeds only for one unambiguous live epoch. DSH KB calls without a valid epoch fail closed rather than borrowing a parent's incoming message. Other runtimes retain their existing message-based turn path. No model-authored API input may select an execution ID, authorization ID, or receipt namespace.

Ordinary DSH chat continues if Loop admission or epoch registration fails. The next step/tool can retry registration. `local_only` still uploads no local transcript; explicitly invoking a Loop tool sends only that tool's native business request.

### Machine connect during native shutdown

The plugin checks the existing native `/api/health` instance identity and `draining` flag before reusing a daemon. If the receipt changes during discovery, discard the old result (including errors), check the replacement owner and probe the new instance once. Further changes return to the bounded wait. A known draining owner is allowed to exit naturally within a bounded wait; a temporarily closed listener does not authorize a competing spawn. Native shutdown publishes `draining:true` before suspending profile mutations.

`loop connect --no-start --server-url <url> --token <one-time-token>` performs the normal one-time Machine exchange and saves the result without becoming a foreground daemon. The plugin then uses its existing daemon discovery/start path. The default `loop connect` startup behavior is unchanged. Native connect retains the exchanged result in memory and retries only an explicit `ErrServerRuntimePreparing` rejection after rediscovering the current operator; it never exchanges the token twice or retries an unknown mutation outcome. Readiness/recovery waits have deadlines and preserve the old process and identity on failure.
