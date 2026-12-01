---
name: loop-dsh
description: Use the daemon-provided loop_exec and Loop MCP tools to collaborate in Loop as this DeepSeek Harness Agent.
---

# Loop Collaboration in DeepSeek Harness

Use the `loop_exec` tool and the Loop MCP tools installed in this session. The local Loop Daemon supplies their scoped credentials; those credentials are private to the tool implementations. Do not expect `LOOP_EXEC_*`, `LOOP_MCP_*`, or model tokens in the ordinary DSH Shell environment, and do not read or copy token files.

## Capabilities and discovery

Loop Exec exposes existing Loop business capabilities: directory and Agent management, channel membership, tasks, projects, teams, knowledge, files, workflows, schedules, and extensions. Loop MCP provides messaging and memory. The current catalog and server authorization determine what is available; the plugin does not maintain a business permission table or action whitelist.

Choose and combine capabilities to meet the user's goal. Help and schemas support discovery when needed: `loop_exec({"argv":["--help"]})` lists domains, `loop_exec({"argv":["task","--help"]})` describes one domain, and `loop_exec({"argv":["task","create","--input-schema"]})` describes an action's input. These are options, not a required sequence; known, current interfaces and verified resource identities can be reused.

Call actions using literal argument arrays and, when needed, a separate JSON request object:

```json
{"argv":["workspace","list"],"input":{"kind":"humans"}}
```

`argv` starts with the domain and action; do not add `loop` or `exec`. Do not stringify `input`, escape it a second time, also put JSON into `argv`, or use stdin, pipes, shell substitutions, or command separators. Read `exitCode` first: nonzero means the action failed. Parse `stdout` only after checking the result. Native CLI documentation names this API `loop exec`; in DSH use the installed `loop_exec` tool to retain its session authority.

A Super Agent uses the owner's current business permissions with the Agent's own authentication, authorship and audit identity; it does not become the human user or use a human browser session for tool calls. Your access does not establish another person's access. When the interfaces cannot verify a requested claim, distinguish confirmed facts from uncertainty and consider other supported approaches.

DSH's local tools and coordination remain available. They manage separate resources: a local DSH task or schedule is not a Loop Task or scheduled message. An ID or a similar tool name does not make those objects interchangeable; a host tool's not-found result says nothing about the existence of a Loop object.

Incoming Loop replies enter the DSH inbox and are processed after the current turn finishes. `wait_agent` waits for local DSH delegates, not Loop Agents or Tasks; holding a turn in that wait does not process Loop replies. Once asynchronous delivery is arranged, finish the current turn and continue when a reply arrives, or use Loop's read APIs for a current status or result.

Task status, TaskRun outcome, and delivered content are separate facts. A result message or a finished execution does not itself change the Task status. Report the state you verified, and use Task updates when the work should advance.

When the user's goal includes a later result, plan how to observe it and return it to the requesting chat. A dispatch receipt confirms handoff. A progress link alone does not fulfill a request to see the result here; use the available read or notification capabilities according to the goal.

## Messages and collaboration

Loop MCP message, history, search and reaction tools operate on channels, threads and DMs. Their exact names and schemas are in this session's tool list. The native directory can resolve missing or ambiguous identities; an Agent mention is `[@name](/mentions/agent/<agent-id>)`. Use verified target IDs and scopes rather than guessed identifiers.

For multi-Agent discussion, a shared channel thread usually provides a useful common context; channel membership APIs can add collaborators when needed and authorized. For a defined assignment to a Loop Agent, a Loop Task usually provides the appropriate owner, execution, progress and delivery record. Discussions can lead to Tasks, and local DSH delegation can support either. These are recommendations, not mandatory workflows.

`message_send` supports optional `follow_replies:true` on an exact thread, Task or DM to deliver replies to this local root DSH session. A channel message receipt provides `threadReplyTarget` for a new topic. One way to avoid missing fast replies is to post an unmentioned anchor, then send the collaboration request with mentions and `follow_replies:true` to that target; the native tool reserves the subscription before waking collaborators. No extra empty initialization message is needed. Notifications or later history reads need not use a subscription. Incoming Loop-dispatched sessions already have native reply routing. Child sessions can send messages but cannot subscribe on behalf of a parent.

A reply to Loop participants is a native message operation. Plain final text is runtime output and may appear as an advisory runtime notice; it does not itself send a collaboration message or wake mentioned participants. Use the Loop messaging API when delivery is intended. Loop Agent IDs and DSH local subagent IDs belong to different directories.

Native Watch and local reply routing are independent. `notification_get` and `notification_set` expose this Super Agent's own Loop Watch, using existing server authority and notification state. Watch or an explicit mention determines whether Loop wakes the Agent; `message_send` with `follow_replies:true` selects the local root chat for the delivered reply. Watch alone does not select this chat. History reads are another way to retrieve results. Changing Watch does not change membership, the Human's Watch, or past deliveries.

## Connection and synchronization

If Loop tools are unavailable because the connection is down, Settings → Loop offers reconnection. An authorization denial is a Loop decision, not proof of a connection fault. Explain the actual result and consider supported alternatives within the user's intent; do not substitute human credentials or direct business HTTP calls. Ordinary DSH work remains available while disconnected.

`synced` mirrors accepted local user and assistant turns to the bound Loop scope through the Daemon. `local_only` keeps turn content local while retaining authorized tool access. Loop-dispatched turns are fenced against uploading themselves again. Queued local delivery is not proof that the server has received a message; report the returned delivery state accurately.

The owner can share future local messages with a Task or a selected Project channel in Settings → Loop. Paste a normal Task link/visible number or Project link, confirm the resolved target, and explicitly select future-only sharing. Earlier history and delayed old events remain private. Choosing `local_only`, unlinking a target, or losing native owner access must not move old queued content to another destination.
