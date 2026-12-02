import { writeDaemonBundle } from "./helpers/daemon-bundle.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { createMockHttpAttachmentRouter } from "./helpers/http-attachment-server.js";
import {
  ConfigStore, DaemonManager, defaultPluginStateDir, DEFAULT_LOOP_SERVER_URL,
  loginAndBootstrap, LoopDshService, normalizeLoopServerUrl, probeDaemonStatus,
  readDaemonReceipt, type DaemonReceipt, type EnsureDaemonResult,
} from "../src/index.js";

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `Timed out: ${label}`);
    await delay(25);
  }
}

test("CLI and plugin share DSH home; changing server clears server-bound authorization", () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-config-lifecycle-"));
  try {
    assert.equal(defaultPluginStateDir(undefined, { DSH_HOME: root }), join(root, "loop-dsh"));
    assert.equal(defaultPluginStateDir(undefined, { DSH_HOME: root, LOOP_DSH_STATE_DIR: join(root, "custom") }), join(root, "custom"));
    const store = new ConfigStore(join(root, "state"));
    assert.equal(store.read().loopServerUrl, DEFAULT_LOOP_SERVER_URL);
    store.update((config) => ({ ...config, oauth: { clientId: "client", refreshToken: "secret" },
      binding: { serverUrl: DEFAULT_LOOP_SERVER_URL, workspaceId: "workspace", agentId: "agent", machineId: "machine", machineName: "Mac", agentName: "DSH", isSuperAgent: true },
    }));
    const changed = store.configure({ loopServerUrl: "http://127.0.0.1:12345" });
    assert.equal(changed.oauth, undefined);
    assert.equal(changed.binding, undefined);
    assert.equal(changed.enabled, false);
    assert.throws(() => normalizeLoopServerUrl("http://127.attacker.example"), /loopback/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("daemon discovery accepts actual receipt fields and rejects remote token destinations", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-receipt-"));
  try {
    mkdirSync(join(root, "run"));
    const receipt = { schemaVersion: 1, desktopApiVersion: 2, instanceId: "instance", pid: process.pid, baseURL: "http://127.0.0.1:43210", controlToken: "secret" };
    const save = (patch: Record<string, unknown>) => writeFileSync(join(root, "run/daemon.json"), JSON.stringify({ ...receipt, ...patch }));
    save({});
    assert.equal(readDaemonReceipt(root)?.baseUrl, receipt.baseURL);
    for (const baseURL of ["http://example.com:43210", "http://localhost:43210", "http://127.attacker.example", "http://user:pass@127.0.0.1", "http://127.0.0.1/path", "http://127.0.0.1?token=x"]) {
      save({ baseURL });
      assert.equal(readDaemonReceipt(root), null, baseURL);
    }
    save({ schemaVersion: 99 });
    assert.equal(readDaemonReceipt(root), null);
    let requested = false;
    assert.equal(await probeDaemonStatus({ ...receipt, baseUrl: "http://example.com" }, async () => { requested = true; return new Response("{}"); }), null);
    assert.equal(requested, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("CLI control operations preserve real host attachment; host observes disconnect and reconnect", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-host-lifecycle-"));
  const controlToken = "private-control-token";
  let connections = 0;
  const router = createMockHttpAttachmentRouter({
    controlToken,
    daemonInstanceId: () => "instance",
    onAttachment: () => { connections++; },
  });
  const server = createServer((req, res) => {
    void router.handle(req, res).then(handled => {
      if (handled) return;
      assert.equal(req.headers["x-loop-control-token"], controlToken);
      assert.equal(req.headers.origin, undefined);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ attached: connections > 0, activeStreams: 0, daemonCapabilities: ["host-session-admission", "durable-local-turns", "local-execution-epochs", "machine-connect-recovery", "source-session-routing", "host-resource-catalog", "host-conversation-mapping", "host-model-selection"] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const configDir = join(root, "loop");
  mkdirSync(join(configDir, "dsh-daemon", "run"), { recursive: true });
  writeFileSync(join(configDir, "dsh-daemon/run/daemon.json"), JSON.stringify({ owner: writeDaemonBundle(root).owner, schemaVersion: 1, desktopApiVersion: 2, instanceId: "instance", pid: process.pid, baseURL: `http://127.0.0.1:${address.port}`, controlToken }));
  const options = { bundledDaemonDir: writeDaemonBundle(root).dir, stateDir: join(root, "state"), loopConfigDir: configDir };
  const host = new LoopDshService({ ...options, hostAdapter: { async openSession() {}, async runTurn() {} } });
  const cli = new LoopDshService(options);
  try {
    host.configStore.update((config) => ({ ...config, oauth: { clientId: "client", refreshToken: "private-refresh-token" } }));
    await host.start();
    assert.equal(host.runtimeBridge.isConnected, true);
    await cli.ensureConnected();
    assert.equal(cli.runtimeBridge.isConnected, false);
    assert.equal(connections, 1, "management CLI must not replace the DSH attachment");
    const status = JSON.stringify(await cli.getStatus());
    assert.equal(status.includes(controlToken), false);
    assert.equal(status.includes("private-refresh-token"), false);
    await cli.disconnect({ revokeOAuth: false });
    await waitFor(() => !host.runtimeBridge.isConnected, "host detach after separate CLI disconnect");
    await cli.ensureConnected();
    await waitFor(() => host.runtimeBridge.isConnected, "host reattach after separate CLI connect");
    assert.equal(connections, 2);
    assert.equal(cli.runtimeBridge.isConnected, false);
  } finally {
    await host.dispose(); await cli.dispose();
    router.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("a responding old or malformed daemon is preserved, never replaced or reported connected", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-old-daemon-"));
  const store = new ConfigStore(join(root, "state"));
  const configDir = join(root, "loop");
  mkdirSync(join(configDir, "dsh-daemon", "run"), { recursive: true });
  writeFileSync(join(configDir, "dsh-daemon/run/daemon.json"), JSON.stringify({ owner: writeDaemonBundle(root).owner, instanceId: "old", pid: process.pid,
    baseURL: "http://127.0.0.1:43210", controlToken: "never-expose-control" }));
  store.configure({ loopConfigDir: configDir, loopBinaryPath: join(root, "must-not-spawn") });
  let response = () => new Response("not found", { status: 404 });
  const fetchImpl = (async () => response()) as typeof fetch;
  const manager = new DaemonManager({ configStore: store, fetchImpl, bundledDaemonDir: writeDaemonBundle(root).dir });
  const service = new LoopDshService({ stateDir: store.stateDir, fetchImpl, bundledDaemonDir: writeDaemonBundle(root).dir });
  try {
    for (const makeResponse of [
      () => new Response("not found", { status: 404 }),
      () => new Response("not json", { status: 200 }),
      () => Response.json({ attached: true, activeStreams: 0 }),
    ]) {
      response = makeResponse;
      await assert.rejects(manager.ensureDaemonRunning(), /bundled Loop Daemon does not support/);
      const status = await service.getStatus();
      assert.equal(status.daemonRunning, true);
      assert.equal(status.bridgeConnected, false);
      assert.equal(status.daemonUpgradeRequired, true);
      assert.equal(JSON.stringify(status).includes("never-expose-control"), false);
      process.kill(process.pid, 0);
    }
    response = () => Response.json({ attached: false, activeStreams: 0, daemonCapabilities: ["host-session-admission", "durable-local-turns", "local-execution-epochs", "machine-connect-recovery", "source-session-routing", "host-resource-catalog", "host-conversation-mapping", "host-model-selection"] });
    assert.equal((await manager.ensureDaemonRunning()).reused, true, "native upgrade is recognized without starting another daemon");
    assert.equal((await service.getStatus()).daemonUpgradeRequired, undefined);
    response = () => new Response("forbidden", { status: 401 });
    await assert.rejects(manager.ensureDaemonRunning(), /rejected discovery/);
  } finally { await service.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test("OAuth ignores stale callbacks, preserves PKCE and enables host only after machine connect", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-oauth-lifecycle-"));
  const store = new ConfigStore(join(root, "state"));
  store.configure({ loopConfigDir: join(root, "loop") });
  const manager = new DaemonManager({ configStore: store });
  const receipt: DaemonReceipt = { schemaVersion: 1, desktopApiVersion: 2, instanceId: "instance", pid: process.pid, baseUrl: "http://127.0.0.1:43210", controlToken: "token" };
  const daemon: EnsureDaemonResult = { receipt, status: { attached: false, activeStreams: 0 }, reused: true };
  manager.connectMachine = async (params) => {
    assert.equal(params.connectToken, "one-time-token");
    assert.equal(store.read().enabled, false);
    return daemon;
  };
  let verifier = "";
  let challenge = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    assert.equal(init?.redirect, "error");
    if (path.endsWith("/register")) {
      const request = JSON.parse(String(init?.body));
      assert.deepEqual(request.grant_types, ["authorization_code", "refresh_token"]);
      return Response.json({ client_id: "client" });
    }
    if (path.endsWith("/token")) {
      const params = new URLSearchParams(String(init?.body));
      verifier = params.get("code_verifier") ?? "";
      assert.equal(params.get("code"), "valid-code");
      return Response.json({ access_token: "access", refresh_token: "refresh", grant_id: "grant" });
    }
    if (path.endsWith("/context")) return Response.json({ workspaceId: "workspace", memberId: "owner-member", machines: [], agents: [] });
    if (path.endsWith("/bootstrap")) return Response.json({ workspaceId: "workspace", machine: { id: "machine", name: "Mac", connectToken: "one-time-token" }, agent: { id: "agent", memberId: "agent-member", name: "DSH", isSuperAgent: true } });
    throw new Error(`Unexpected OAuth request: ${path}`);
  };
  try {
    await loginAndBootstrap({ configStore: store, daemonManager: manager, fetchImpl, callbackTimeoutMs: 3_000,
      onAuthorizeUrl: async (raw) => {
        const authorize = new URL(raw);
        challenge = authorize.searchParams.get("code_challenge") ?? "";
        const callback = new URL(authorize.searchParams.get("redirect_uri")!);
        callback.searchParams.set("state", "stale-state");
        callback.searchParams.set("code", "stale-code");
        // Browser cookies are shared across loopback ports. An oversized request
        // must remain bounded without cancelling the legitimate login.
        assert.equal((await fetch(callback, { headers: { Cookie: `local=${"x".repeat(80 * 1024)}` } })).status, 431);
        const browserHeaders = { Cookie: `local=${"x".repeat(32 * 1024)}` };
        assert.equal((await fetch(callback, { headers: browserHeaders })).status, 400);
        callback.searchParams.set("state", authorize.searchParams.get("state")!);
        callback.searchParams.set("code", "valid-code");
        assert.equal((await fetch(callback, { headers: browserHeaders })).status, 200);
      },
    });
    const { createHash } = await import("node:crypto");
    assert.equal(createHash("sha256").update(verifier).digest("base64url"), challenge);
    assert.equal(store.read().enabled, true);
    assert.equal(store.read().binding?.agentId, "agent");
    assert.equal(store.read().binding?.memberId, "agent-member");
    assert.equal(store.read().binding?.ownerMemberId, "owner-member");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("daemon spawn failures are rejected without uncaught child-process errors", async () => {
  if (process.platform === "win32") return;
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-spawn-"));
  try {
    const binary = join(root, "broken-loop");
    writeFileSync(binary, "#!/missing-loop-interpreter\n", { mode: 0o755 });
    const store = new ConfigStore(join(root, "state"));
    store.configure({ loopConfigDir: join(root, "loop"), loopBinaryPath: binary });
    const manager = new DaemonManager({ configStore: store, startupTimeoutMs: 2_000, bundledDaemonDir: writeDaemonBundle(root, readFileSync(binary)).dir });
    await assert.rejects(() => manager.ensureDaemonRunning(), /Failed to start loop daemon/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("machine connect never follows a changed profile and cancels its own in-flight CLI", async () => {
  if (process.platform === "win32") return;
  for (const phase of ["daemon-discovery", "binary-discovery", "child-running"] as const) {
    const root = mkdtempSync(join(tmpdir(), "loop-dsh-connect-fence-"));
    const started = join(root, "started.json"), written = join(root, "credentials-written.json");
    const cli = join(root, "loop.mjs");
    writeFileSync(cli, `#!${process.execPath}\n` + `
      import {writeFileSync} from 'node:fs';
      const state={profile:process.env.LOOP_CONFIG_DIR,pid:process.pid};
      writeFileSync(${JSON.stringify(started)},JSON.stringify(state));
      setTimeout(()=>writeFileSync(${JSON.stringify(written)},JSON.stringify(state)),1000);
    `, { mode: 0o755 });
    const store = new ConfigStore(join(root, "state"));
    const profileA = join(root, "profile-a"), profileB = join(root, "profile-b");
    store.configure({ loopConfigDir: profileA, loopBinaryPath: cli, loopServerUrl: "http://127.0.0.1:1" });
    const manager = new DaemonManager({ configStore: store });
    let reached!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    manager.ensureDaemonRunning = async () => {
      if (phase === "daemon-discovery") { reached(); await gate; }
      return { receipt: { instanceId: "fixture" }, reused: true } as EnsureDaemonResult;
    };
    manager.ensureBinary = async () => cli;
    if (phase === "binary-discovery") manager.ensureBinary = async () => { reached(); await gate; return cli; };
    try {
      const pending = manager.connectMachine({ serverUrl: "http://127.0.0.1:1", connectToken: "synthetic-secret-token" });
      const rejection = assert.rejects(pending, error => {
        assert.match(String(error), /configuration changed|cancel|aborted/i);
        assert.equal(String(error).includes("synthetic-secret-token"), false); return true;
      });
      if (phase === "child-running") await waitFor(() => existsSync(started), "connect CLI started in original profile");
      else await entered;
      store.configure({ loopConfigDir: profileB, loopServerUrl: "http://127.0.0.1:2" });
      release(); await rejection;
      assert.equal(existsSync(written), false, `${phase}: old authorization must not write credentials after the profile changes`);
      if (phase === "child-running") {
        const actual = JSON.parse(readFileSync(started, "utf8"));
        assert.equal(actual.profile, join(profileA,"dsh-daemon"), "CLI environment is frozen before all asynchronous discovery");
        await waitFor(() => { try { process.kill(actual.pid, 0); return false; } catch { return true; } }, "cancelled CLI exits");
      } else assert.equal(existsSync(started), false, `${phase}: superseded connect must not spawn`);
      assert.equal(existsSync(profileB), false, "the newer profile remains untouched");
    } finally { release(); rmSync(root, { recursive: true, force: true }); }
  }
});

test("daemon startup rechecks a changed profile before spawning its discovered binary", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-start-fence-"));
  const store = new ConfigStore(join(root, "state"));
  store.configure({ loopConfigDir: join(root, "profile-a") });
  const manager = new DaemonManager({ configStore: store });
  manager.ensureBinary = async () => { store.configure({ loopConfigDir: join(root, "profile-b") }); return join(root, "must-not-execute"); };
  try { await assert.rejects(manager.ensureDaemonRunning(), /configuration changed/); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test("a newly spawned incompatible daemon is stopped without stopping a shared process", async () => {
  if (process.platform === "win32") return;
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-owned-old-"));
  const configDir = join(root, "loop");
  const binary = join(root, "old-loop.mjs");
  writeFileSync(binary, `#!${process.execPath}\n` + `
    import { createServer } from 'node:http';
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const run = join(process.env.LOOP_CONFIG_DIR, 'run'); mkdirSync(run, {recursive:true});
    const server = createServer((_req,res) => {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({attached:false,activeStreams:0}));});
    server.listen(0,'127.0.0.1',()=>writeFileSync(join(run,'daemon.json'),JSON.stringify({owner:{kind:'cli',pid:process.pid,id:process.argv.at(-1)},instanceId:'owned-old',pid:process.pid,baseURL:'http://127.0.0.1:'+server.address().port,controlToken:'local-test'})));
  `, { mode: 0o755 });
  const store = new ConfigStore(join(root, "state"));
  store.configure({ loopConfigDir: configDir, loopBinaryPath: binary });
  const manager = new DaemonManager({ configStore: store, bundledDaemonDir: writeDaemonBundle(root, readFileSync(binary)).dir });
  try {
    await assert.rejects(manager.ensureDaemonRunning(), /bundled Loop Daemon does not support/);
    const receipt = JSON.parse(readFileSync(join(configDir, "dsh-daemon/run/daemon.json"), "utf8")) as { pid: number };
    assert.notEqual(receipt.pid, process.pid);
    assert.throws(() => process.kill(receipt.pid, 0), /ESRCH/);
    process.kill(process.pid, 0);
  } finally { await manager.stopOwnedDaemon(); rmSync(root, { recursive: true, force: true }); }
});

test("a separate CLI disconnect cancels pending OAuth and fences a late daemon connection", async () => {
  for (const phase of ["before-callback", "during-connect"] as const) {
    const root = mkdtempSync(join(tmpdir(), "loop-dsh-oauth-fence-"));
    const store = new ConfigStore(root);
    store.configure({ loopConfigDir: join(root, "loop") });
    const manager = new DaemonManager({ configStore: store });
    const daemon = { receipt: { baseUrl: "http://127.0.0.1:1", controlToken: "control", instanceId: "instance" }, reused: true } as EnsureDaemonResult;
    const disconnect = async () => {
      await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "disconnect", "--state-dir", root]);
      assert.equal(store.read().enabled, false);
    };
    let connected = false;
    manager.connectMachine = async () => {
      connected = true;
      await disconnect();
      return daemon;
    };
    const fetchImpl: typeof fetch = async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/register")) return Response.json({ client_id: "client" });
      if (path.endsWith("/token")) return Response.json({ access_token: "access" });
      if (path.endsWith("/context")) return Response.json({ workspaceId: "workspace", machines: [], agents: [] });
      if (path.endsWith("/bootstrap")) return Response.json({ workspaceId: "workspace", machine: { id: "machine", name: "Mac", connectToken: "one-time-token" }, agent: { id: "agent", name: "DSH", isSuperAgent: true } });
      throw new Error(`Unexpected OAuth request: ${path}`);
    };
    try {
      await assert.rejects(loginAndBootstrap({ configStore: store, daemonManager: manager, fetchImpl, callbackTimeoutMs: 3_000,
        onAuthorizeUrl: async (raw) => {
          if (phase === "before-callback") return disconnect();
          const authorize = new URL(raw);
          const callback = new URL(authorize.searchParams.get("redirect_uri")!);
          callback.searchParams.set("state", authorize.searchParams.get("state")!);
          callback.searchParams.set("code", "valid-code");
          assert.equal((await fetch(callback)).status, 200);
        },
      }), /cancelled/);
      assert.equal(connected, phase === "during-connect");
      assert.equal(store.read().enabled, false);
      assert.equal(store.read().binding, undefined);
      assert.equal(store.read().oauth, undefined);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test("host reconciliation rechecks a disconnect received while old sessions are closing", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-stop-race-"));
  const host = new LoopDshService({ stateDir: root, hostAdapter: { async openSession() {}, async runTurn() {} } });
  const cli = new LoopDshService({ stateDir: root });
  let stopped!: () => void;
  let finishStop!: () => void;
  const entered = new Promise<void>(resolve => { stopped = resolve; });
  const release = new Promise<void>(resolve => { finishStop = resolve; });
  let starts = 0;
  host.runtimeBridge.stop = async () => { stopped(); await release; };
  host.runtimeBridge.start = async () => { starts++; };
  try {
    const pending = host.start();
    await entered;
    await cli.disconnect({ revokeOAuth: false });
    finishStop();
    await pending;
    assert.equal(starts, 0);
  } finally { finishStop(); await host.dispose(); await cli.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test("host shutdown closes the shared attachment while session releases are still draining", async () => {
  for (const operation of ["disconnect", "dispose", "reconcile"] as const) {
    const root = mkdtempSync(join(tmpdir(), "loop-dsh-stop-drain-"));
    const host = new LoopDshService({ stateDir: root, hostAdapter: { async openSession() {}, async runTurn() {} } });
    let finishReleases!: () => void;
    const releases = new Promise<void>(resolve => { finishReleases = resolve; });
    let cleanupStarted = false, stopped = false, completed = false;
    const cleanup = async () => { cleanupStarted = true; await releases; };
    // Model a native session release waiting for the still-live host stream.
    // The global detach must start without serially waiting out every release.
    (host as unknown as { localSessions: unknown }).localSessions = { reset: cleanup, dispose: cleanup, reconcile: async () => {} };
    host.runtimeBridge.stop = async () => { stopped = true; };
    host.runtimeBridge.start = async () => {};
    const pending = (operation === "disconnect" ? host.disconnect({ revokeOAuth: false })
      : operation === "dispose" ? host.dispose() : host.start()).then(() => { completed = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(cleanupStarted, true, operation);
      assert.equal(stopped, true, `${operation} must revoke the attachment before waiting for every local release`);
      assert.equal(completed, false, "shutdown must still join the release work");
      finishReleases();
      await pending;
      assert.equal(completed, true);
    } finally { finishReleases(); await pending; await host.dispose(); rmSync(root, { recursive: true, force: true }); }
  }
});

test("sign-out remembers the confirmed Machine and Agent so reauthorization reuses the connected daemon identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-sign-in-again-"));
  const service = new LoopDshService({ stateDir: root });
  const binding = { serverUrl: DEFAULT_LOOP_SERVER_URL, workspaceId: "workspace", machineId: "original-machine", machineName: "Original Mac", agentId: "original-agent", agentName: "Original DSH", isSuperAgent: true };
  service.configStore.update(config => ({ ...config, loopConfigDir: join(root, "loop"), enabled: true, binding, oauth: { clientId: "old", refreshToken: "old-refresh" } }));
  const manager = new DaemonManager({ configStore: service.configStore });
  manager.connectMachine = async () => ({ receipt: { baseUrl: "http://127.0.0.1:1", controlToken: "control", instanceId: "instance" }, reused: true }) as EnsureDaemonResult;
  let reused = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/register")) return Response.json({ client_id: "new-client" });
    if (path.endsWith("/token")) return Response.json({ access_token: "access", refresh_token: "new-refresh" });
    if (path.endsWith("/context")) return Response.json({ workspaceId: "workspace", memberId: "owner-member", machines: [{ id: binding.machineId }], agents: [{ id: binding.agentId }] });
    if (path.endsWith("/bootstrap")) {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.existingMachineId, binding.machineId);
      assert.equal(body.existingAgentId, binding.agentId);
      assert.equal(Object.hasOwn(body, "agentName"), false, "reauthorization must preserve the remote display name");
      assert.equal(body.isSuperAgent, true);
      reused = true;
      return Response.json({ workspaceId: "workspace", machine: { id: binding.machineId, name: binding.machineName, connectToken: "one-time-token" }, agent: { id: binding.agentId, name: binding.agentName, isSuperAgent: true } });
    }
    throw new Error(`Unexpected request: ${path}`);
  };
  try {
    await service.disconnect({ revokeOAuth: false });
    assert.equal(service.configStore.read().binding, undefined);
    assert.equal(service.configStore.read().oauth, undefined);
    assert.deepEqual(service.configStore.read().lastBinding, binding);
    await loginAndBootstrap({ configStore: service.configStore, daemonManager: manager, fetchImpl,
      onAuthorizeUrl: async raw => {
        const authorize = new URL(raw);
        const callback = new URL(authorize.searchParams.get("redirect_uri")!);
        callback.searchParams.set("state", authorize.searchParams.get("state")!);
        callback.searchParams.set("code", "code");
        assert.equal((await fetch(callback)).status, 200);
      },
    });
    assert.equal(reused, true);
    assert.equal(service.configStore.read().enabled, true);
    assert.equal(service.configStore.read().binding?.machineId, binding.machineId);
    assert.equal(service.configStore.read().lastBinding?.agentId, binding.agentId);
    service.configure({ loopServerUrl: "http://127.0.0.1:12345" });
    assert.equal(service.configStore.read().lastBinding, undefined, "remembered identities are bound to their server");
  } finally { await service.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test("remembered identities are not suggested across workspaces or outside the newly authorized owner's context", async () => {
  for (const scope of ["other-workspace", "other-owner"] as const) {
    const root = mkdtempSync(join(tmpdir(), "loop-dsh-remembered-scope-"));
    const store = new ConfigStore(root);
    store.update(config => ({ ...config, loopConfigDir: join(root, "loop"), enabled: false, lastBinding: {
      serverUrl: DEFAULT_LOOP_SERVER_URL, workspaceId: "old-workspace", machineId: "old-machine", machineName: "Old Mac", agentId: "old-agent", agentName: "Old DSH", isSuperAgent: true,
    } }));
    const manager = new DaemonManager({ configStore: store });
    manager.connectMachine = async () => { throw new Error("Must not connect after a rejected bootstrap"); };
    let bootstrapChecked = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/register")) return Response.json({ client_id: "client" });
      if (path.endsWith("/token")) return Response.json({ access_token: "access" });
      if (path.endsWith("/context")) return Response.json({
        workspaceId: scope === "other-workspace" ? "new-workspace" : "old-workspace", memberId: "new-owner",
        machines: scope === "other-workspace" ? [{ id: "old-machine" }] : [], agents: scope === "other-workspace" ? [{ id: "old-agent" }] : [],
      });
      if (path.endsWith("/bootstrap")) {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.existingMachineId, undefined, scope);
        assert.equal(body.existingAgentId, undefined, scope);
        bootstrapChecked = true;
        return new Response("Permission denied", { status: 403 });
      }
      throw new Error(`Unexpected request: ${path}`);
    };
    try {
      await assert.rejects(loginAndBootstrap({ configStore: store, daemonManager: manager, fetchImpl,
        onAuthorizeUrl: async raw => {
          const authorize = new URL(raw);
          const callback = new URL(authorize.searchParams.get("redirect_uri")!);
          callback.searchParams.set("state", authorize.searchParams.get("state")!);
          callback.searchParams.set("code", "code");
          assert.equal((await fetch(callback)).status, 200);
        },
      }), /403/);
      assert.equal(bootstrapChecked, true);
      assert.equal(store.read().enabled, false);
      assert.equal(store.read().binding, undefined);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
