import { writeDaemonBundle } from "./helpers/daemon-bundle.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { ConfigStore, DaemonManager, DaemonCompatibilityError, DaemonDrainingError, probeDaemonStatus, REQUIRED_DAEMON_CAPABILITIES, type EnsureDaemonResult } from "../src/index.js";

test("only authenticated legacy runtime status identifies an old daemon after a generic 401", async () => {
  const receipt = { schemaVersion: 1 as const, desktopApiVersion: 2 as const, baseUrl: "http://127.0.0.1:1234", controlToken: "fixture", pid: process.pid, instanceId: "old" };
  for (const [legacy, expected] of [
    [Response.json({ attached: false, activeStreams: 0 }), DaemonCompatibilityError],
    [new Response(null, { status: 401 }), /rejected discovery/],
    [Response.json({}), /rejected discovery/],
  ] as const) {
    const urls: string[] = [];
    await assert.rejects(probeDaemonStatus(receipt, async (url, init) => {
      assert.equal(new Headers(init?.headers).get("X-Loop-Control-Token"), "fixture");
      urls.push(String(url));
      return urls.length === 1 ? new Response(null, { status: 401 }) : legacy;
    }), expected);
    assert.deepEqual(urls, [
      receipt.baseUrl + "/api/local/v1/runtimes/deepseek-harness/status",
      receipt.baseUrl + "/api/internal/runtimes/deepseek-harness/status",
    ]);
  }
});

for (const transientStatus of [200, 429, 503]) {
test(`daemon discovery waits through native drain/status ${transientStatus} without spawning or killing the shared owner`, async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-drain-"));
  const configDir = join(root, "loop"); mkdirSync(join(configDir, "dsh-daemon", "run"), { recursive: true });
  let instanceId = "old-instance", draining = true, statusRequests = 0, statusCode = transientStatus;
  const server = createServer((req, res) => {
    assert.equal(req.headers["x-loop-control-token"], "control");
    assert.equal(req.headers.origin, undefined);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/health") { res.end(JSON.stringify({ instanceId, draining })); }
    else {
      statusRequests++;
      // Finish one drain cycle, then replace the instance between status and health.
      if (statusRequests === 2) {
        draining = false;
        statusCode = 200;
        instanceId = "new-instance";
        saveReceipt();
      }
      res.statusCode = statusCode;
      res.end(JSON.stringify({ attached: false, activeStreams: 0, daemonCapabilities: REQUIRED_DAEMON_CAPABILITIES }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const bundle = writeDaemonBundle(root);
  const saveReceipt = () => writeFileSync(join(configDir, "dsh-daemon/run/daemon.json"), JSON.stringify({ owner: bundle.owner, instanceId, pid: process.pid,
    baseURL: `http://127.0.0.1:${address.port}`, controlToken: "control" }));
  saveReceipt();
  const store = new ConfigStore(join(root, "state")); store.configure({ loopConfigDir: configDir });
  const manager = new DaemonManager({ configStore: store, bundledDaemonDir: bundle.dir, startupTimeoutMs: 2_000 });
  manager.ensureBinary = async () => { throw new Error("A live draining daemon must never cause a second spawn"); };
  try {
    const ready = await manager.ensureDaemonRunning();
    assert.equal(statusRequests, 3, "the replacement must pass its own status probe");
    assert.equal(ready.receipt.instanceId, instanceId); assert.equal(ready.reused, true);
    process.kill(process.pid, 0);
    for (const terminalStatus of [400, 401, 403, 404]) {
      statusCode = terminalStatus;
      await assert.rejects(manager.ensureDaemonRunning(), terminalStatus === 404 ? /bundled Loop Daemon does not support/ : /rejected discovery/);
    }
    statusCode = 200;
    draining = true;
    const bounded = new DaemonManager({ configStore: store, bundledDaemonDir: bundle.dir, startupTimeoutMs: 25 });
    bounded.ensureBinary = manager.ensureBinary;
    await assert.rejects(bounded.ensureDaemonRunning(), /still shutting down.*preserved/);
    process.kill(process.pid, 0);
    const closedListener = new DaemonManager({ configStore: store, bundledDaemonDir: bundle.dir, startupTimeoutMs: 25,
      fetchImpl: async () => { throw new TypeError("listener closed before the old process exited"); } });
    closedListener.ensureBinary = manager.ensureBinary;
    await assert.rejects(closedListener.ensureDaemonRunning(), /unavailable.*preserved/);
    process.kill(process.pid, 0);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(root, { recursive: true, force: true }); }
});
}

test("discovery only accepts a replacement after checking its owner and probing its own receipt", async t => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-receipt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(join(root, "state"));
  store.configure({ loopConfigDir: root });
  const bundle = writeDaemonBundle(root);
  const run = join(root, "dsh-daemon", "run");
  mkdirSync(run, { recursive: true });
  const save = (id: string, owner = bundle.owner) => writeFileSync(join(run, "daemon.json"), JSON.stringify({
    owner, pid: process.pid, instanceId: id, baseURL: "http://127.0.0.1:43210", controlToken: id,
  }));
  for (const scenario of ["unchanged", "foreign", "stale-success", "stale-401", "churn"]) {
    save("old");
    const probes: string[] = [];
    const manager = new DaemonManager({ configStore: store, bundledDaemonDir: bundle.dir, fetchImpl: async (url, init) => {
      const id = new Headers(init?.headers).get("X-Loop-Control-Token");
      if (String(url).endsWith("/api/health")) {
        return Response.json({ instanceId: scenario === "unchanged" ? "different" : id });
      }
      probes.push(String(id));
      if (id === "new" && scenario === "churn") save("newer");
      if (id === "old" && scenario !== "unchanged") {
        save("new", scenario === "foreign" ? { ...bundle.owner, id: "foreign" } : bundle.owner);
        if (scenario === "stale-401") return new Response(null, { status: 401 });
      }
      return Response.json({ attached: id === "new", activeStreams: 0, daemonCapabilities: REQUIRED_DAEMON_CAPABILITIES });
    } });
    manager.ensureBinary = async () => { throw new Error("unexpected spawn"); };
    if (scenario === "churn") {
      await assert.rejects(manager.inspectRunningDaemon(), DaemonDrainingError);
      assert.deepEqual(probes, ["old", "new"]);
    } else if (scenario === "unchanged" || scenario === "foreign") {
      await assert.rejects(manager.ensureDaemonRunning(), scenario === "unchanged" ? /identity changed/ : /Another process owns/);
      assert.deepEqual(probes, ["old"]);
    } else {
      const ready = await manager.ensureDaemonRunning();
      assert.equal(ready.receipt.instanceId, "new");
      // A 401 also probes the legacy status endpoint with the original receipt.
      assert.deepEqual(probes, scenario === "stale-401" ? ["old", "old", "new"] : ["old", "new"]);
      assert.equal(ready.status.attached, true);
      assert.equal(ready.reused, true);
    }
  }
});

test("connect invokes native no-start once and rediscovers the shared daemon after saving", async () => {
  if (process.platform === "win32") return;
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-connect-once-"));
  const binary = join(root, "loop.mjs"), capture = join(root, "capture.json");
  writeFileSync(binary, `#!${process.execPath}\nimport{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(capture)},JSON.stringify({argv:process.argv.slice(2),profile:process.env.LOOP_CONFIG_DIR,leaked:!!process.env.LOOP_EXEC_TEST_SECRET}));\n`, { mode: 0o755 });
  const store = new ConfigStore(join(root, "state")); store.configure({ loopConfigDir: join(root, "profile"), loopBinaryPath: binary });
  const manager = new DaemonManager({ configStore: store, env: { ...process.env, LOOP_EXEC_TEST_SECRET: "must-not-inherit" } });
  manager.ensureBinary = async () => binary;
  let discoveries = 0;
  manager.ensureDaemonRunning = async () => ({ receipt: { instanceId: ++discoveries === 1 ? "old" : "new" }, reused: true }) as EnsureDaemonResult;
  try {
    const ready = await manager.connectMachine({ serverUrl: "https://loop.example.com", connectToken: "one-time" });
    const execution = JSON.parse(readFileSync(capture, "utf8"));
    assert.deepEqual(execution.argv, ["connect", "--no-start", "--server-url", "https://loop.example.com", "--token", "one-time"]);
    assert.equal(execution.profile, join(root, "profile", "dsh-daemon")); assert.equal(execution.leaked, false);
    assert.equal(discoveries, 2); assert.equal(ready.receipt.instanceId, "new");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
