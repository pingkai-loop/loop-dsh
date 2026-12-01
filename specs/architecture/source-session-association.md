# Local source session association and replies

> Status: implemented contract; requires `source-session-routing`.

This extends the existing Machine / Agent / attached DSH Runtime model. The
daemon remains the sole owner of local bindings, association generations,
watermarks, outbound retention and delivery routing. It introduces neither an
external-host identity nor another transcript database. Server IAM remains the
authority for each business operation.

## Explicit future-message association

DSH Settings → Loop explains automatic channel/workspace and topic/session
mapping, offers per-session privacy, and displays existing extra associations
with a Stop sharing action. Creating a Task/Project association is not a Settings
workflow. Automatic conversation mapping does not depend on these extra
associations; its contract lives in [daemon-runtime-protocol](./daemon-runtime-protocol.md).

The owner-authenticated association RPC and daemon endpoints remain compatible
for integrations. A caller can resolve a normal Task link or visible number
(`#T123`), or a Project page link. A Project preview returns linked channels
that Loop currently authorizes; it is not yet a sharing destination. Before
creating an association, the owner confirms the canonical target and that only
future messages will be shared. This host privacy confirmation does not replace
Loop's business authorization. The host
reads the public `session.seq` next-event offset and supplies the last accepted
sequence as `confirmedSourceSequence`; a browser-supplied watermark is ignored.
Sequence numbers start at zero; an empty session therefore confirms `-1`.

The authenticated owner RPC calls daemon control:

`POST /api/internal/runtimes/deepseek-harness/bindings/association/resolve`
checks the selected resource without changing a binding. Its body carries the
same identity and typed association as mutation. The canonical title and exact
target are shown before the owner confirms sharing.
The local control response may omit an empty `linkedChannels` list. A canonical
Project preview with no selected channel and no target/scope normalizes that
omission to an empty list; it cannot enable confirmation. Partially resolved
targets or non-Project responses still fail validation.

`POST /api/internal/runtimes/deepseek-harness/bindings/association`

```json
{
  "serverUrl": "https://loop.example",
  "workspaceId": "ws_example",
  "agentId": "agt_example",
  "dshSessionId": "session-example",
  "expectedGeneration": 0,
  "confirmedSourceSequence": 42,
  "association": { "kind": "task", "taskId": "task_example" }
}
```

A Project association is `{ "kind": "project", "projectId": "proj_example",
"channelId": "ch_example" }`. Null removes the association. Every successful
mutation advances `associationGeneration`, including removal. A stale
`expectedGeneration` is rejected. The response is `{binding: HostSessionBinding}`;
the binding adds `association`, `associationGeneration`, and
`confirmedSourceSequence`. A resolved association also contains canonical
`target`, `scopeId`, and optional `title` for clear user feedback.

Daemon resolution uses the existing Agent-authenticated server API:

`POST /api/v1/workspaces/:workspaceId/agents/:agentId/runtime/host-sessions/association/resolve`

Request `{association}` returns `{association,target,scopeId,title,ownerMemberId,latestSeq}`. Workspace,
Machine, Agent and current Human owner derive from native authentication.
Task permissions and the actual Project → selected channel relation are checked
server-side. A successful resolution does not grant access or freeze permission.
A Project-only preview omits `channelId` and returns canonical Project identity,
`title`, and `linkedChannels:[{id,title,target}]`, with empty target/scopeId.
This is not an association; choosing a channel must resolve an exact target
before an integration can confirm sharing. Persisted mutations and public
message writes use canonical complete identities, never unresolved links.

Every eligible DSH event captures its original `sourceSequence` and current
`associationGeneration` synchronously when the public session event arrives.
Unknown association state or a mutation in progress uses generation zero and
does not authorize public projection. Queues and retries must never substitute a
later generation or target.

The existing local-turn upload and native host-session message requests carry
these two fields. Each local event retains its primary destination: its mapped
Loop conversation or the original owner DM for explicit DM synchronization.
Only `sourceSequence > confirmedSourceSequence`, a matching live generation,
and current native authority allow a second projection into the associated
target. That second request includes the typed association; the server resolves
the destination and rechecks live permissions in the message write transaction.
It does not trust an arbitrary caller-supplied destination.

All newly enqueued private and public writes also carry daemon-pinned
`expectedOwnerMemberId`. The server checks this expectation against the live
native owner before writing and inside the message transaction. A bootstrap
owner hint is never a permission grant. Private queued content from an old owner
must not continue to an old DM after ownership changes; older queue records
without a pinned owner fail closed. Public `sourceSequence:0` is valid and must
remain explicit JSON rather than being omitted as a zero value.

The two destinations have stable distinct idempotency IDs. The daemon journal
pins destination, source sequence, generation and owner identity at enqueue.
Association mutation is serialized against source-session sends: old in-flight
writes finish before the new generation is acknowledged. Queued obsolete public
projections are discarded; their private copies remain eligible. Old events are
never moved or replayed into a newly selected target. Target deletion, loss of
permission, owner changes, disconnection and `local_only` cannot make a new
destination inherit old queued content.

## Exact original-session replies

Native `notification_get` / `notification_set` expose the existing Loop Scope
notification state for the authenticated Super Agent's own member. They are
ordinary native MCP tools, forwarded unchanged by this plugin. Loop checks live
owner authority and existing participation and stores `auto-wake` / `no-wake`
in the canonical notification setting. This controls ordinary future wakeups;
explicit mentions and Task assignee responsibility retain native semantics.
It does not alter the Human's Watch, create membership, replay old updates, or
choose a DSH destination. `follow_replies` separately records that destination.
An Agent may choose explicit mentions, Watch, or later history retrieval as its
collaboration needs require; the plugin imposes no workflow or business gate.

The native MCP outbound action records an explicit follow-replies receipt with
the current authenticated Process and exact source DSH session. The daemon uses
its existing delivery and HostSessionBinding journal to route subscribed topic
replies to that session. It must not replace the Agent-wide main binding, choose
the most recently opened session, or infer a source from a message title.

The daemon resolves and revalidates exact reply targets using
`POST /api/v1/workspaces/:workspaceId/agents/:agentId/runtime/resolve-channel`,
with `{target,purpose:"source_reply",expectedOwnerMemberId}`. It reuses the
existing `{scopeId,targetKey}` response and authorizes only an existing exact
thread, Task, or DM under the live native Super Agent owner. The expectation
must match that owner; the check creates neither conversations nor memberships.
The default write-prepare purpose and `review_context` retain their existing
semantics. These checks use native Agent authentication through the daemon.

The daemon classifies target families with the shared native target parser.
A new subscription remains pending, blocking delivery until the canonical send
receipt commits its `acceptedSeq` watermark. Resolver responses do not introduce
a second sequence or owner snapshot.

Reply routing requires the same server/workspace/Agent/owner identity, current
binding generation and `synced` mode. Subagent source identification, if accepted,
must be verified against the root Process's registered child lineage. A caller
cannot claim another session merely by sending a header.

Explicit follow-replies is enabled only for local host-admitted root sessions (`hostSessionOnly`). Native Loop-dispatched roots retain existing delivery routing and reject this option explicitly.
Child follow-replies is rejected explicitly; ordinary child MCP sending remains
available under the child's inherited native authority. It must never silently
subscribe the parent in place of the child.

Delivery uses the existing authenticated daemon dispatch, host stream,
clientInputId and durable input acknowledgement. A host-only session permits
only explicitly scoped subscribed replies; it does not expose arbitrary local
transcript events. The injected message uses `source.kind = "loop-runtime"` and
its response is observed only for that Loop-owned turn. Local-turn sync suppresses
both this input and its continuation, including mixed local steering, to prevent
echo. `local_only`, owner/credential revocation and stale generations reject
delivery rather than redirecting it to another session.

The daemon supplies `sourceSessionReply:{scopeId,subscriptionGeneration}` on
prompt, input-status, and cancellation frames. The host persists this metadata
with the exact accepted input. The public awaited `agent/pre-step` hook checks
the current daemon binding's receipt and live subscription generation, then
calls `POST /api/internal/runtimes/deepseek-harness/bindings/replies/validate`
with `{serverUrl,workspaceId,agentId,dshSessionId,clientInputId}` before
the queued input can surface as a model user message. This control request
contains no message body. The daemon revalidates current native server
permission and returns `{valid:true}`. Stale or pending
subscriptions fail closed; unrelated private messages in the same proposed step
are retained. A definite stale generation or lost permission returns HTTP 409
with `retryable:false`. Temporary server transport/408/429/5xx failure returns
HTTP 503 with `retryable:true`; the host restores exactly the claimed input ID
and its persisted source metadata to the durable inbox without waking a turn.
Unknown transport failures also retain the input without allowing execution.
The native delivery reconciler can subsequently resume that same queued input;
the plugin adds no retry loop or alternate delivery journal. A deferred input
does not emit a provisional remote turn start/end or completion.

After fresh server validation and a read-only input-status result of `queued`,
the daemon may send the existing `session/prompt` RPC with
`{sessionId,clientInputId,resumeQueued:true,sourceSessionReply}` and **no**
`prompt` or `contentBlocks`. The host only wakes the exact persisted inbox item,
with its original message ID, content and subscription metadata, when idle.
Missing items fail closed; already surfaced/terminal items are acknowledged
without execution. Concurrent wake retries coalesce until the public pre-step
guard observes that input, where authorization is checked again. Input-status
remains strictly read-only.

Switching to `local_only` immediately suppresses late output,
removes only subscribed reply inputs and cancels only a running Loop-owned turn,
while keeping local tools and private inbox messages. Every output callback
also checks current identity/privacy, not just the initial enqueue.

Native MCP `message_send` accepts optional `follow_replies:boolean`. For a new
topic, send a channel anchor without Agent mentions and read its existing
`threadReplyTarget`; then send the actual collaboration message with mentions
and `follow_replies:true` to that target. The native send path calls the existing
writable `resolve-channel` owner with the frozen `expectedOwnerMemberId`, checks
the read-only reply resolver, reserves the source subscription, and only then
sends the business message. It creates no empty initialization message and
cannot awaken workers before reserving the exact source. Existing threads,
Task discussions and DMs need only the followed business send.

Native successful message receipts retain their existing `targetKey` and
accepted sequence semantics. The daemon commits a reservation only when that
receipt matches the canonical scope. Pending reservations cannot deliver text;
concurrent reservation conflicts are explicit rather than guessed. Public
binding metadata exposes `replySubscriptions` with `serverUrl`, `workspaceId`,
`ownerMemberId`, `target`, `scopeId`, `scopeType`, `afterSeq`, `generation`, and
optional `pending`; `replyReceipts` contains `inputId`, `scopeId`, and
`subscriptionGeneration`. These are provenance and recovery facts, not grants.

On definite revocation, `session/cancel` may carry the exact `clientInputId` and
persisted `sourceSessionReply` with `keepInbox:true`. The host removes only that
matching queued input and cancels only a turn actively executing that input;
private inputs and other subscriptions remain untouched. This cleanup does not
require renewed permission to execute, including after `local_only`, but the
authenticated stream and original Agent/scope/input/generation must match.
No parallel push transport is authorized.
