# Product Specification: Loop for DeepSeek Harness

> Canonical path: `specs/product/README.md`
> Status: living-spec

## 1. Product Positioning

`@pingkai/loop-dsh` connects a user's DeepSeek Harness (DSH) installation to a native Loop `Machine`, attached `deepseek-harness` Runtime, and standard Agent. The Agent uses daemon-provided Loop MCP and `loop exec` capabilities, subject to Server authorization. The plugin provides connection controls and a live DSH session adapter; the canonical Loop business UI and business objects remain Loop-owned.

A native Super Agent acts with its owner's current Loop business authority, including membership management where that owner is authorized. This owner-equivalence is enforced by Loop IAM and native tools; the plugin neither substitutes Human credentials nor imposes its own reduced permission list.

## 2. Setup and Connection Lifecycle

1. In DSH Desktop, install the plugin archive through Settings → Plugins and enable it. Desktop owns that profile; the standalone CLI cannot mutate it. Web/headless profiles may use the public `dsh plugin --profile <profile> add ./loop-dsh.tgz` command. The package uses public DSH/Cordis surfaces and requires no native addon compilation or host source edits.
2. Open DSH Settings → Loop. Enter the Loop service URL if it differs from `https://loop.pingcap.cn`, then select sign-in. DSH Desktop opens the OAuth authorization URL in the default system browser. DSH Web opens a browser tab. A visible link resumes the same pending authorization. Progress, cancellation and errors stay visible in Settings.
3. Approve workspace access. Bootstrap creates or reuses an owned Machine and `deepseek-harness` Agent. Sign-in requests native Super Agent by default; Loop remains the authority for eligibility and permissions. Super Agent uses continuous `sessionMode=agent`; reconnecting preserves existing model configuration.
4. The plugin verifies the archive in its package and starts its own daemon. It reuses only a private receipt with the same bundle fingerprint. OAuth connects the private Machine.
5. The live DSH host attaches its real session adapter. Settings displays a green connected badge only after the selected server and runtime are connected, alongside the selected workspace/Agent and an **Open Loop workspace** link. Healthy connections do not show repeated sign-in or save-address controls. First sign-in saves the entered URL; changing services is a separate explicit action. The session section explains automatic workspace mapping and offers only per-session sync privacy. Manual Task/Project association creation is not part of Settings; existing associations remain visible and can be stopped. Recover/reconnect/update actions appear when relevant. Left navigation keeps Tasks visible and lists Inbox, Contacts, Projects, Workflows, Knowledge, Drive, DataSpaces, Experts & Skills, and Connectors under the native More menu. Selecting a panel while disconnected shows the connection prompt in DSH. The sign-in button opens OAuth in the system browser. Once connected, the selected workspace-qualified business page opens inside DSH. The browser consent covers both connecting the Machine and signing in as the Human to embedded pages. The plugin passes a short-lived page ticket only to the configured Loop origin. Loop uses separate partitioned cookies and checks the Human identity before opening each page. Older servers can still connect the Machine. They need the optional embedded-page login capability for authenticated panels. DSH connection status follows the daemon binding. The CLI can perform login and daemon setup but does not pretend to attach a runtime without a host adapter.
6. Loop deliveries open or resume their mapped DSH session. The session receives scoped instructions, model selection, MCP and `loop_exec`; accepted prompts enter the durable DSH inbox and run asynchronously. Visible Loop replies and Task results must be confirmed in Loop.

Settings uses the host's authenticated owner-only DSH connection RPC. The browser does not receive the daemon control token or call daemon-internal endpoints.

Loop resource references in local DSH answers open through the host's public Sidebar resource extension and its existing Browser tab. The plugin forwards the original session's server/workspace plus the `/mentions/...` reference to Loop's workspace-qualified browser entry. Loop resolves the resource and applies its normal browser authentication and server authorization. The plugin does not probe resource permissions or maintain a resource-kind routing table. Original navigation context comes from the daemon-provided session context or existing sync journal metadata, never the currently selected workspace as a guess for an old session.

Universal releases (`loop-dsh.tgz`) contain one compressed group per CPU architecture for macOS, Linux and Windows on x64 and ARM64. The plugin reads only the local architecture and installs the executable matching the operating system. Releases also publish smaller single-platform archives (`loop-dsh-<platform>-<arch>.tgz`, built via `--target <platform>-<arch>`) that declare their single `os`/`cpu` restriction and bundle only that platform's daemon. Missing or corrupt bundled artifacts are installation errors; the plugin reports them rather than silently downloading a replacement. Source checkouts also require a staged platform archive to start a daemon. The independent executable is not a Node native addon and installs without `postinstall` compilation.

### Connect with an Agent Access Token

In Loop Web, open the target Agent's **Settings → Access Tokens**, create a token and copy it when shown. In DSH **Settings → Loop**, confirm the server address, expand **Use Access Token**, paste the token and select **Connect**. The server binds the Machine to that Agent using its existing name and permissions. The token is used only for bootstrap and is cleared from the form on submission. To view an embedded page as the Human, use its browser sign-in prompt.

For headless login, pipe the token from your secret store to `loop-dsh login --access-token-stdin`. Alternatively, pass `loop-dsh login --access-token <token>` where command-line arguments are safe to expose. Specify one token source. Plain `loop-dsh login` always starts the browser flow, even when `LOOP_ACCESS_TOKEN` is set.

### Disconnect and Reconnect

`disconnect` first persists `enabled=false`, clears the active OAuth metadata and workspace binding, and detaches this host. It then attempts OAuth revocation. If the remote revoke fails, report that failure while keeping the plugin locally disconnected. A delayed login callback must not re-enable a canceled or disconnected configuration.

The plugin observes its configuration so CLI changes reach a running host. Plugin disposal or disconnect does not stop a shared daemon, erase `servers.yaml`, revoke the Machine credential, or delete DSH sessions. Those are separate user actions. `connect` enables this configuration and ensures the daemon is running; after an explicit disconnect cleared the binding, sign in again to restore workspace identity. Changing the service URL clears old OAuth/binding/artifact metadata and disables the old connection until a fresh login.

Loading an updated plugin, reconnecting, signing in and running `loop-dsh upgrade`
can all activate a newer bundled daemon in the same private profile. Discovery
alone is read-only. Before replacing a live older bundle, verify its CLI owner,
private executable and launch arguments, authenticated instance and process
start time. Verify and install the replacement before asking the idle process
to exit. Recheck the attachment, active streams, profile and receipt before
signalling, then wait for exit. Preserve busy, foreign, newer and unverifiable
instances. A bound host retries when the old attachment closes. Matching bundles
are reused across plugin-only updates.

Automatic recovery joins an upgrade initiated by this plugin. When a previously
healthy daemon disappears during a native service restart, recovery allows a
short reattachment window before starting a replacement. Fresh installations
have no such wait. A conflicting live owner is preserved.

## 3. State Locations and CLI

Plugin state and daemon state have separate locations:

- Live DSH host: explicit plugin `stateDir`, then `LOOP_DSH_STATE_DIR`, then `<profileContext.home>/loop-dsh`; standalone fallback is `$DSH_HOME/loop-dsh` or `~/.dsh/loop-dsh`.
- CLI: `--state-dir` overrides the path; `--dsh-home /absolute/host-home` selects `<host-home>/loop-dsh`. Without those flags, `LOOP_DSH_STATE_DIR`, then `DSH_HOME`, then `~/.dsh` determine the location. Use the same location as the running host.
- The daemon profile defaults to `<stateDir>/daemon`. A configured data root uses `<root>/dsh-daemon`. Its receipt is `run/daemon.json` and its executable is `bin/<archive-sha256>/loop` (`loop.exe` on Windows).

```bash
loop-dsh configure --server-url https://loop.pingcap.cn --dsh-home /absolute/host-home
loop-dsh login --dsh-home /absolute/host-home
loop-dsh status --dsh-home /absolute/host-home
loop-dsh sync-mode --session <dsh-session-id> --mode local_only --dsh-home /absolute/host-home
loop-dsh sync-mode --session <dsh-session-id> --mode synced --dsh-home /absolute/host-home
loop-dsh connect --dsh-home /absolute/host-home
loop-dsh disconnect --dsh-home /absolute/host-home
loop-dsh upgrade --dsh-home /absolute/host-home
```

`login --no-browser` prints the authorization URL. `--super-agent false` requests an ordinary Agent. The upgrade action ensures the packaged daemon is ready.

## 4. Session Sync and Privacy

- **Loop → DSH:** a mapped conversation resumes its existing DSH Session. A new channel topic or direct channel `@mention` creates or reuses a same-name DSH workspace and creates its Session there (direct channel mentions use `#<channelName>` as their fallback title); a no-channel conversation uses the DSH default location. The daemon retains channel and scope IDs, so later renames do not change the destination. Tasks and existing native session routes retain their original scope rules.
- **DSH → Loop (`synced`):** local user/final assistant messages are sent through the daemon into the current Loop workspace. A named DSH workspace maps to a Loop channel and each Session to a topic. On the first match, Loop reuses an accessible same-name channel (joining when allowed), or creates a suffixed channel if the existing name is inaccessible. A default/unassigned DSH Session creates a no-channel conversation. Subsequent turns use the stored IDs. Existing legacy bindings retain their destination. Each Session keeps its own binding and original working directory.
- **Local scratch (`local_only`):** the plugin persists this choice even offline and sends no local conversation content to the daemon. Switching back does not promise historical backfill. This mode controls local-turn upload; it does not grant or revoke Loop business permissions.
- **Echo fencing:** Loop-dispatched inputs carry `source.kind="loop-runtime"` and are not mirrored back as local turns. The Server also fences the originating Agent so locally synchronized messages do not wake it again.
- **Failure visibility:** daemon-owned durable upload status reports pending/failed counts and a safe error. A 202 response means queued locally, not received by Loop. Reconnection replays queued records only after the current host's identity and privacy snapshot is checked; terminal failures require explicit retry. The plugin has no separate upload database, and a local transcript alone is not delivery proof.

See the [protocol contract](../architecture/daemon-runtime-protocol.md) for bindings, input acknowledgement, cancellation, resume and stream events. Business API usage and source-backed examples are in the [Super Agent API guide](../../docs/super-agent-api.html).

### Context and capability discovery

Attached DSH Sessions receive identity, role, policy and the current input context. General Loop manuals and resource inventories are not eagerly inserted into every Session. The plugin uses DSH's native on-demand MCP loader; `loop_exec` help/schema discovers current business APIs, and `loop_guide` provides optional guidance for one relevant capability. User and role instructions remain intact. Loading a capability does not grant authority: Loop continues to authenticate the Agent and enforce its current permissions on each request.

The initial Loop tool surface contains `loop_exec`, `loop_guide`, and the native MCP loader. The loader advertises compact tool names/descriptions; complete tool schemas appear after the Agent requests them. Resource contents are fetched by the Agent when relevant, rather than loaded merely because the user opened the selector. A selected `@` or `/` resource contributes its readable reference, not the inventory behind the selector. Model catalog metadata serves the model picker and is not prompt content. These are discovery surfaces, not a mandatory sequence: known valid interfaces and resource IDs can be used directly.

Sent references use DSH's public user-text renderer to display compact resource
names, including historical canonical links. Activating one opens its canonical destination inside the DSH resource pane. Relative
links retain their source Session's server/workspace; full links retain their
original destination. Copy, model input and synchronization retain the
original canonical address; presentation neither fetches resource bodies nor
changes authorization.

Context acceptance inspects actual model request transcripts, distinguishing Loop additions from the host's own tools, Skills and instructions. Counting registered tools alone does not establish that large manuals or catalogs were omitted from the prompt.

## 5. Configuration Surface

`config-v3.json` uses schema version 3 and atomic restricted-file writes. Its containing directory is private where the filesystem supports POSIX modes.

| Field | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Whether this configuration may attach and upload local turns. Explicit disconnect persists `false`. |
| `loopServerUrl` | `https://loop.pingcap.cn` | HTTPS Loop origin/base path; HTTP is allowed only for loopback development. No embedded credentials, query or fragment. |
| `loopConfigDir` | Unset | Optional parent directory for the private daemon profile. |
| `autoDownloadBinary` | Legacy | Retained for configuration compatibility. Provisioning uses the packaged archive. |
| `sessionSyncModes` | `{}` (`synced` default) | Per-DSH-session `synced` / `local_only` choices. |
| `oauth` | Unset | Bootstrap client/grant/refresh metadata; refresh token is excluded from public projections. |
| `binding` | Unset | Selected Server, workspace, Machine and Agent identity; not an independent authorization grant. |
| `daemonArtifact` | Unset | Bootstrap-advertised download/version/digest metadata. |
| `connectionGeneration` | Unset | Internal generation fence for late authorization callbacks across host/CLI processes; not a user setting. |

A responding daemon that lacks the plugin's required native `daemonCapabilities` is not treated as absent. The current list is maintained in `REQUIRED_DAEMON_CAPABILITIES` in `daemon-manager.ts` and generated into the HTML API guide; it covers session admission, durable uploads, execution epochs, connection recovery, source routing, resource discovery, conversation mapping, and model selection. Settings shows an actionable compatibility error and the native upgrade entry. The plugin never starts a competing daemon to bypass an incompatible live instance. Older managed executables can be replaced from the bundle when their native `--version -f json` metadata establishes that this is not a downgrade; unknown or newer versions are preserved.

Settings distinguishes local DSH attachment from the native Loop server connection. A disconnected or revoked server is never labeled Connected merely because the local bridge remains open. Reconnect and sign-in preserve an identity that the server still offers. Explicit Machine eviction deletes its Agents in Loop; a later sign-in can provision a new identity. Previously bound DSH sessions retain their original identity/history and cannot silently borrow that new Agent's authority; start a new session for the new identity.

When the server connection is ready but local session tools are still being admitted or automatically retried, Settings shows Preparing Loop tools. Connected requires admission to settle without an error; exhausted retries remain visible as a connection failure. This presentation uses the existing bounded admission lifecycle and does not change Daemon or business authorization behavior.

Transient local synchronization failures retain message order and IDs while the host remains running, with bounded retry delays and a visible waiting state. This includes daemon discovery reporting a live but temporarily unavailable or draining owner; discovery must neither discard pending input nor start a competing daemon. This pre-acceptance queue is in memory; only a daemon acceptance receipt confirms durable queuing. Privacy or connection identity changes cancel pending work rather than redirect it. Composer selections serialize as readable canonical resource links, carrying only the selected resource identity, not its contents or the full catalog.
