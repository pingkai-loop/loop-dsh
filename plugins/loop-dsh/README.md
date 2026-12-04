# `@pingkai/loop-dsh`

Connect DeepSeek Harness (DSH) to Loop through the native Machine → Loop Daemon → attached Runtime → Agent path.

**Requirements**: DeepSeek Harness **`>=0.2.2-rc.5`** (supports public `0.2.2-rc.5` Desktop/CLI builds as well as `0.2.3-alpha.3+`) and Node.js **`>=24.9.0`**.

- **OAuth 2.1 + PKCE Bootstrap** (`/api/v1/auth/oauth/{register,authorize,token,bootstrap/context,bootstrap}`)
- **Plugin-owned Loop Daemon**. The plugin verifies its bundled platform archive and starts one headless daemon in its private profile. It reuses a running instance only when the receipt identifies the same packaged daemon.
- **Attached `deepseek-harness` Runtime Bridge** (pure HTTP/SSE via `http://127.0.0.1:<port>/api/local/v1/runtimes/deepseek-harness/attachments` with `X-Loop-Control-Token`)
- **Native Loop tools**: local DSH root sessions obtain scoped Exec/MCP capabilities through daemon admission; subagents inherit their parent's authority. Loop owns business authorization and Agent attribution.
- **Bidirectional Session Sync** (`POST /api/local/v1/runtimes/deepseek-harness/{bindings,local-turns}` with `synced` / `local_only` session controls, incoming channel/thread/DM workspace mapping, and echo suppression)

Open **Settings → Loop**, select the Loop server and sign in. The panel shows the current workspace, Agent, connection and sync state, with reconnect, disconnect, upgrade and workspace navigation. Use the same DSH home for CLI operations: `loop-dsh status --dsh-home /absolute/dsh-home`.

The private profile defaults to `<stateDir>/daemon`. An explicit data root uses `<root>/dsh-daemon`. The verified executable lives at `bin/<archive-sha256>/loop` (`loop.exe` on Windows). Universal releases include all six supported OS/CPU targets in two zstd groups. The plugin verifies the selected group and executable offline. A platform archive includes the daemon for that target.

Install the update directly in Settings → Plugins. When the updated plugin loads, it automatically replaces an idle older private daemon and reconnects using the saved Machine. If another DSH host still uses that profile, close it after its work finishes. The connected profile retries automatically. You can also select **Upgrade Loop Daemon** in Settings → Loop or run `loop-dsh upgrade`.

OAuth tokens only authorize login/bootstrap. Workspace, message, task, knowledge and MCP operations run through Loop Daemon under the Agent's own identity. `local_only` prevents local transcript upload; disconnect disables this plugin's attachment without deleting shared Machine credentials or stopping the shared daemon. A queued sync receipt does not prove server delivery.
