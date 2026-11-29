---
name: loop-dsh
description: Use the daemon-provided loop_exec and Loop MCP tools to collaborate in Loop as this DeepSeek Harness Agent.
---

# Loop Collaboration in DeepSeek Harness

Use the `loop_exec` tool and the Loop MCP tools installed in this session. The local Loop Daemon supplies their scoped credentials; those credentials are private to the tool implementations. Do not expect `LOOP_EXEC_*`, `LOOP_MCP_*`, or model tokens in the ordinary DSH Shell environment, and do not read or copy token files.

## Discover and call business actions

Discover domains with `loop_exec({"argv":["--help"]})`, then actions with `loop_exec({"argv":["task","--help"]})`. Before an unfamiliar action, inspect its live schema, for example `loop_exec({"argv":["task","create","--input-schema"]})`.

Call actions using literal argument arrays and, when needed, a separate JSON request object:

```json
{"argv":["workspace","list"],"input":{"kind":"humans"}}
```

`argv` starts with the domain and action; do not add `loop` or `exec`. Do not stringify `input`, escape it a second time, also put JSON into `argv`, or use stdin, pipes, shell substitutions, or command separators. Read `exitCode` first: nonzero means the action failed. Parse `stdout` only after checking the result. Native CLI documentation names this API `loop exec`; in DSH use the installed `loop_exec` tool to retain its session authority.

Use the schema-discovered actions for tasks, projects, milestones, knowledge, drives, data spaces, workflows, Agents and other available domains. Availability and permission are decided by Loop. A Super Agent uses the owner's allowed business capabilities with the Agent's own authentication, authorship and audit identity; it does not become the human user or use a human browser session for tool calls.

## Messages and collaboration

Use the provided Loop MCP message, history, search and reaction tools for channels, threads and DMs. Discover their exact current names and input schemas from this session's tools. Resolve identities through the native directory before addressing someone; an Agent mention is `[@name](/mentions/agent/<agent-id>)`. Keep target IDs and scopes from verified responses rather than guessing them.

For replies to return to this exact local root session opened in DSH, use the native `message_send` tool with `follow_replies:true` on an existing exact thread, Task or DM target. For a new topic, post a channel anchor **without Agent mentions**, read the returned `threadReplyTarget`, then send the collaboration request with mentions and `follow_replies:true` to that exact thread target. The native message tool prepares the thread and reserves the exact original-session subscription before workers are awakened. No extra empty initialization message is needed. The separate read-only subscription resolver remains read-only. Each independent local session follows its own topic; never use the Agent-wide main session as a substitute. Incoming Loop-dispatched sessions already use native reply routing and cannot request this local-session follow option. Child sessions can send ordinary messages but cannot subscribe a parent to their replies.

## Connection and synchronization

If Loop tools are missing or an action is denied, report the actual failure; do not substitute an unrelated shell, human credentials or fabricated success. The owner can open Settings → Loop and reconnect. The ordinary DSH conversation remains usable while disconnected.

`synced` mirrors accepted local user and assistant turns to the bound Loop scope through the Daemon. `local_only` keeps turn content local while retaining authorized tool access. Loop-dispatched turns are fenced against uploading themselves again. Queued local delivery is not proof that the server has received a message; report the returned delivery state accurately.

The owner can share future local messages with a Task or a selected Project channel in Settings → Loop. Paste a normal Task link/visible number or Project link, confirm the resolved target, and explicitly select future-only sharing. Earlier history and delayed old events remain private. Choosing `local_only`, unlinking a target, or losing native owner access must not move old queued content to another destination.
