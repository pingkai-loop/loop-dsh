# Product Specification: Loop for DeepSeek Harness (`@pingkai/loop-dsh`)

> Canonical path: `specs/product/README.md`
> Status: living-spec

## 1. Product Positioning

`@pingkai/loop-dsh` turns a user's DeepSeek Harness (DSH) installation into a native workspace `Machine` + `deepseek-harness` `Runtime` + standard `Agent` in Loop. Users collaborate with the agent across Loop channels, threads, DMs, Tasks, Knowledge Bases, and Workflows while retaining full live visibility and direct interaction inside DSH.

## 2. End-to-End User Journey

1. **Install `@pingkai/loop-dsh`**: install `loop-dsh.tgz` in DSH (`dsh plugin --profile desktop add ./loop-dsh.tgz` or via DSH Settings -> Plugins). No native C/C++ compilation is required.
2. **Configure & Sign In via OAuth PKCE**:
   - Optionally set a custom `loopServerUrl` (e.g. self-hosted or staging Loop Server) and/or `loopBinaryPath`.
   - Run `loop-dsh login` (or `ctx.loopDsh.loginAndBootstrap()`), approve workspace access in the browser, and let bootstrap automatically provision or reuse your `Machine` and `deepseek-harness` `Agent` (defaulting to native Super Agent when eligible).
3. **Automatic `loop daemon` Setup**:
   - Reuses an already-running Loop Desktop or CLI `loop daemon` (`~/.loop/run/daemon.json`) if present.
   - Otherwise downloads and SHA-256-verifies `~/.loop/bin/loop` (`%USERPROFILE%\.loop\bin\loop.exe` on Windows) from the server's `daemonArtifact` metadata, starts `loop daemon`, and connects the `Machine`.
4. **Bidirectional Collaboration & Privacy Control**:
   - **Loop -> DSH**: mentioning or DMing the Agent in Loop streams the turn inside the mapped DSH session with `loop exec` and Loop MCP tools enabled.
   - **DSH -> Loop (`synced`)**: typing directly in a bound DSH session mirrors user and assistant messages to the Loop conversation (defaulting unbound sessions to the owner's DM with that Agent) without self-echo wakes.
   - **Local Scratch (`local_only`)**: running `loop-dsh sync-mode --session <id> --mode local_only` keeps that DSH session private on the local machine.
5. **Seamless Binary Upgrades**:
   - Run `loop-dsh upgrade` (delegating to `loop upgrade`) to verify SHA-256 checksums and atomically update `~/.loop/bin/loop` across Linux, macOS, and Windows.

## 3. Configuration Surface (`config.json`, schema v2)

| Field | Default | Description |
| --- | --- | --- |
| `loopServerUrl` | `https://loop.pingcap.cn` | Target Loop Server base URL for OAuth login and bootstrap. |
| `loopConfigDir` | `~/.loop` | Local Loop profile/runtime receipt directory (`LOOP_CONFIG_DIR`). |
| `loopBinaryPath` | `~/.loop/bin/loop` | Explicit override path for standalone headless `loop` CLI binary. |
| `autoDownloadBinary` | `true` | Automatically download & SHA-256-verify `daemonArtifact` when `loop` CLI is absent. |
| `sessionSyncModes` | `{}` (`synced` default) | Per-DSH-session override map (`"synced"` or `"local_only"`). |
