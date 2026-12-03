import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ConfigStore } from "../src/config.js";
import { DaemonManager } from "../src/daemon-manager.js";
import { loginAndBootstrap, normalizeHostPlatform } from "../src/oauth-bootstrap.js";

const token = "loop_at_test-private-credential";
const serverUrl = "https://loop.example";
const receipt = { schemaVersion: 1, desktopApiVersion: 2, instanceId: "instance", pid: 1,
  baseUrl: "http://127.0.0.1:1122", controlToken: "daemon-control" };
const binding = { serverUrl, workspaceId: "workspace", machineId: "machine", machineName: "Private Mac",
  agentId: "pinned", agentName: "Pinned Agent", memberId: "agent-member", ownerMemberId: "owner", isSuperAgent: false };

function setup(t: TestContext, running: "native" | "legacy" | "absent") {
  const dir = mkdtempSync(join(tmpdir(), "dsh-access-token-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configStore = new ConfigStore(dir);
  const old = { ...binding, agentId: "previous-agent", isSuperAgent: true };
  configStore.update(c => ({ ...c, loopServerUrl: serverUrl, enabled: true, binding: old, lastBinding: old,
    oauth: { clientId: "browser", pageUserId: "old-user", refreshToken: "old-refresh", pageSessionTicket: "old-ticket" } }));
  const daemonManager = new DaemonManager({ configStore });
  const status = { attached: false, activeStreams: 0, daemonCapabilities: running === "native" ? ["local-http-api"] : [] };
  const daemon = { receipt, status, reused: true };
  daemonManager.inspectRunningDaemon = async () => running === "absent" ? null : daemon;
  daemonManager.ensureDaemonRunning = async () => daemon;
  const calls: unknown[] = [];
  daemonManager.connectMachine = async params => { calls.push(params); return daemon; };
  t.mock.method(Server.prototype, "listen", () => assert.fail("token login opened a listener"));
  const options = { configStore, daemonManager, accessToken: "  " + token + "\n", requestPageSession: true,
    openBrowser: true, onAuthorizeUrl: () => assert.fail("token login requested browser authorization"), workDir: "/work" };
  return { options, configStore, calls };
}

function assertSaved(store: ConfigStore) {
  const saved = store.read();
  assert.equal(saved.enabled, true);
  assert.deepEqual(saved.lastBinding, saved.binding);
  assert.deepEqual(saved.binding, binding);
  assert.equal(saved.oauth, undefined);
  const json = readFileSync(store.configPath, "utf8");
  for (const secret of [token, "accessToken", "old-refresh", "old-ticket", "old-user"]) assert.ok(!json.includes(secret));
}

test("native Agent token login consumes the synchronous binding without authorization or polling", async t => {
  const { options, configStore, calls } = setup(t, "native");
  const requests: string[] = [];
  const result = await loginAndBootstrap({ ...options, fetchImpl: async (input, init) => {
    requests.push(String(input));
    assert.equal(init?.method, "POST");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("X-Loop-Control-Token"), receipt.controlToken);
    assert.equal(headers.get("origin"), null);
    assert.equal(headers.get("authorization"), null);
    assert.deepEqual(JSON.parse(String(init?.body)), { serverUrl, accessToken: token, runtime: "deepseek-harness",
      machineName: binding.machineName, workDir: "/work",
      clientName: "Loop for DeepSeek Harness", hostSource: "dsh" });
    return Response.json({ phase: "connected", loginId: "done", binding });
  } });
  assert.equal(result.binding.agentId, "pinned");
  assert.deepEqual(requests, [receipt.baseUrl + "/api/local/v1/auth/login"]);
  assert.deepEqual(calls, []);
  assertSaved(configStore);
});

test("native Agent token login forwards an explicit existingMachineId", async t => {
  const { options } = setup(t, "native");
  const existingMachineId = "explicit-machine";
  await loginAndBootstrap({ ...options, existingMachineId, fetchImpl: async (input, init) => {
    assert.equal(String(input), receipt.baseUrl + "/api/local/v1/auth/login");
    assert.equal(JSON.parse(String(init?.body)).existingMachineId, existingMachineId);
    return Response.json({ phase: "connected", binding: { ...binding, machineId: existingMachineId } });
  } });
});

for (const running of ["legacy", "absent"] as const) {
  test(`Agent token bootstraps directly with ${running} daemon and exchanges only the Machine connect token`, async t => {
    const { options, configStore, calls } = setup(t, running);
    const requests: string[] = [];
    const overrides = running === "legacy" ? { agentName: "explicit", isSuperAgent: false } : {};
    await loginAndBootstrap({ ...options, ...overrides, fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      assert.equal(url.origin, serverUrl);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
      assert.equal(init?.redirect, "error");
      if (url.pathname.endsWith("/context")) {
        assert.equal(init?.method, "GET");
        assert.deepEqual(Object.fromEntries(url.searchParams), { ...normalizeHostPlatform(), runtime: "deepseek-harness" });
        return Response.json({ workspaceId: "workspace", memberId: "owner", machines: [{ id: "machine" }], agents: [{ id: "previous-agent" }] });
      }
      assert.equal(init?.method, "POST");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.runtime, "deepseek-harness");
      assert.equal(body.existingMachineId, "machine");
      assert.equal(body.existingAgentId, undefined);
      assert.equal(body.isSuperAgent, overrides.isSuperAgent);
      assert.equal(body.agentName, overrides.agentName);
      return Response.json({ workspaceId: "workspace", machine: { id: "machine", name: "Private Mac", connectToken: "exchange" },
        agent: { id: "pinned", name: "Pinned Agent", memberId: "agent-member", isSuperAgent: false } });
    } });
    assert.deepEqual(requests, ["/api/v1/auth/oauth/bootstrap/context", "/api/v1/auth/oauth/bootstrap"]);
    assert.deepEqual(calls, [{ serverUrl, connectToken: "exchange" }]);
    assertSaved(configStore);
  });
}

for (const endpoint of ["native", "context", "bootstrap"] as const) {
  test(`Agent token rejection at ${endpoint} omits reflected credentials and preserves the active binding`, async t => {
    const { options, configStore, calls } = setup(t, endpoint === "native" ? "native" : "absent");
    for (const status of [401, 403]) {
      await assert.rejects(loginAndBootstrap({ ...options, fetchImpl: async input => {
        if (endpoint === "bootstrap" && String(input).endsWith("runtime=deepseek-harness")) {
          return Response.json({ workspaceId: "workspace", agents: [], machines: [] });
        }
        return new Response("rejected " + token, { status });
      } }), error => error instanceof Error && error.message.includes(String(status)) && !error.message.includes(token));
      assert.equal(configStore.read().binding?.agentId, "previous-agent");
      assert.deepEqual(calls, []);
    }
  });
}

for (const running of ["native", "absent"] as const) {
  for (const cancel of ["signal", "generation"] as const) {
    test(`Agent token ${running} login aborts the pending request on ${cancel} change`, { timeout: 5_000 }, async t => {
      const { options, configStore, calls } = setup(t, running);
      const abort = new AbortController();
      let entered!: () => void;
      const ready = new Promise<void>(resolve => { entered = resolve; });
      const pending = loginAndBootstrap({ ...options, signal: abort.signal, fetchImpl: async (_input, init) => {
        entered();
        return await new Promise<Response>((_resolve, reject) =>
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }));
      } });
      await ready;
      if (cancel === "signal") abort.abort();
      else configStore.configure({ loopServerUrl: "https://new.example" });
      // The config watcher is intentionally unreferenced in a standalone process.
      const keepAlive = setTimeout(() => {}, 5_000);
      try { await assert.rejects(pending, /abort|cancel/i); }
      finally { clearTimeout(keepAlive); }
      assert.equal(configStore.read().binding?.agentId, cancel === "signal" ? "previous-agent" : undefined);
      assert.deepEqual(calls, []);
    });
  }
}

test("a late native response cannot re-enable a connection after a server change", async t => {
  const { options, configStore } = setup(t, "native");
  await assert.rejects(loginAndBootstrap({ ...options, fetchImpl: async () => {
    configStore.configure({ loopServerUrl: "https://new.example" });
    return Response.json({ phase: "connected", binding });
  } }), /cancel/i);
  assert.equal(configStore.read().enabled, false);
  assert.equal(configStore.read().binding, undefined);
});

test("an abort during Machine exchange cannot publish the pending token binding", async t => {
  const { options, configStore } = setup(t, "absent");
  const abort = new AbortController();
  options.daemonManager.connectMachine = async (_params, _hint, operation) => {
    assert.ok(operation?.signal);
    abort.abort();
    return { receipt, status: { attached: false, activeStreams: 0 }, reused: true };
  };
  await assert.rejects(loginAndBootstrap({ ...options, signal: abort.signal, fetchImpl: async input =>
    new URL(String(input)).pathname.endsWith("/context")
      ? Response.json({ workspaceId: binding.workspaceId, agents: [], machines: [] })
      : Response.json({ workspaceId: binding.workspaceId, agent: { id: binding.agentId },
        machine: { id: binding.machineId, name: binding.machineName, connectToken: "exchange" } }),
  }), /abort/i);
  assert.equal(configStore.read().enabled, false);
  assert.equal(configStore.read().binding, undefined);
  assert.equal(configStore.read().lastBinding?.agentId, "previous-agent");
  assert.equal(configStore.read().oauth, undefined);
});
