# `@pingkai/loop-dsh`

Connect DeepSeek Harness (DSH) to Loop through the native Machine → Loop Daemon → attached Runtime → Agent path.

**Requirements**: DeepSeek Harness **`>=0.2.2-rc.5`** (supports public `0.2.2-rc.5` Desktop/CLI builds as well as `0.2.3-alpha.3+`) and Node.js **`>=24.9.0`**.

- **OAuth 2.1 + PKCE Bootstrap** (`/api/v1/auth/oauth/{register,authorize,token,bootstrap/context,bootstrap}`)
- **Shared Loop Daemon**: reuse a compatible live Desktop/CLI daemon from `~/.loop/run/daemon.json`. Each release publishes both a universal `loop-dsh.tgz` (all 6 OS/CPU archives) and smaller per-platform `loop-dsh-<platform>-<arch>.tgz` archives (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`); each verifies the bundled `.tar.zst` SHA-256 and atomically installs it into `~/.loop/bin` with no separate daemon download, compiler, or Node native addon.
- **Attached `deepseek-harness` Runtime Bridge** (pure HTTP/SSE via `http://127.0.0.1:<port>/api/local/v1/runtimes/deepseek-harness/attachments` with `X-Loop-Control-Token`)
- **Native Loop tools**: local DSH root sessions obtain scoped Exec/MCP capabilities through daemon admission; subagents inherit their parent's authority. Loop owns business authorization and Agent attribution.
- **Bidirectional Session Sync** (`POST /api/local/v1/runtimes/deepseek-harness/{bindings,local-turns}` with `synced` / `local_only` session controls, incoming channel/thread/DM workspace mapping, and echo suppression)

Open **Settings → Loop**, select the Loop server and sign in. The panel shows the current workspace, Agent, connection and sync state, with reconnect, disconnect, upgrade and workspace navigation. Use the same DSH home for CLI operations: `loop-dsh status --dsh-home /absolute/dsh-home`.

Binary selection is live daemon → explicit `loopBinaryPath` → compatible managed binary → bundled artifact. Source checkouts without a bundle may use PATH or the legacy SHA-256-verified download fallback. Universal releases (`loop-dsh.tgz`) include macOS, Linux and Windows on x64/arm64; per-platform releases (`loop-dsh-<platform>-<arch>.tgz`) bundle only that target's daemon and explicitly restrict their `os`/`cpu`.

An incompatible live daemon produces an actionable upgrade error; the plugin does not start a competing instance. **Upgrade Loop Daemon** delegates to native `loop upgrade`, using a verified local archive for packaged releases. Native upgrade owns instance checks, backup, restart and rollback; an Electron-owned Loop Desktop daemon uses its Desktop updater. Reconnection waits for a compatible running daemon.

OAuth tokens only authorize login/bootstrap. Workspace, message, task, knowledge and MCP operations run through Loop Daemon under the Agent's own identity. `local_only` prevents local transcript upload; disconnect disables this plugin's attachment without deleting shared Machine credentials or stopping the shared daemon. A queued sync receipt does not prove server delivery.
