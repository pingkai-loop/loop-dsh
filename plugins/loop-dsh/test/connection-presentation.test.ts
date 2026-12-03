import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionPresentation, syncDeliveryPresentation, en, zh } from "../src/client.js";
import type { ConnectionView } from "../src/connection-ui.js";
import { LoopDshService } from "../src/service.js";

test("connection UI distinguishes local attachment from the selected server's real native connection", () => {
  const view: ConnectionView = { login: { phase: "idle" }, status: {
    config: { schemaVersion: 3, autoDownloadBinary: false, sessionSyncModes: {}, binding: {
      serverUrl: "https://loop.example/prefix", workspaceId: "workspace", machineId: "machine", machineName: "Machine", agentId: "agent", agentName: "Agent", isSuperAgent: true,
    } }, daemonRunning: true, daemonReceipt: null, bridgeConnected: true,
    bridgeStatus: { attached: true, activeStreams: 0 },
  } };
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "serverUnknown" });
  for (const [state, label] of [["connected", "connected"], ["connecting", "serverConnecting"], ["disconnected", "serverDisconnected"], ["revoked", "serverRevoked"], ["unknown", "serverUnknown"]] as const) {
    view.status.bridgeStatus!.serverConnection = { serverUrl: "https://loop.example/prefix/", workspaceId: "workspace", state };
    assert.deepEqual(connectionPresentation(view), { connected: state === "connected", label });
    assert.ok(en[label] && zh[label]);
  }
  view.status.bridgeStatus!.serverConnection = { serverUrl: "https://loop.example/prefix", workspaceId: "workspace", state: "connected" };
  view.status.localSessionsConnecting = true;
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "toolsConnecting" });
  assert.ok(en.toolsConnecting && zh.toolsConnecting);
  view.status.localSessionsConnecting = false;
  view.status.syncError = "DSH session local could not sync to Loop: HTTP 403";
  assert.deepEqual(connectionPresentation(view), { connected: true, label: "connected" });
  delete view.status.syncError;
  view.status.connectionError = "Admission retries exhausted";
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "error" });
  delete view.status.connectionError;
  assert.deepEqual(connectionPresentation(view), { connected: true, label: "connected" });
  view.status.bridgeStatus!.serverConnection = { serverUrl: "https://loop.example/prefix", workspaceId: "other-workspace", state: "connected" };
  assert.equal(connectionPresentation(view).label, "serverUnknown");
  view.status.bridgeConnected = false; assert.equal(connectionPresentation(view).label, "daemonReady");
  view.status.daemonUpgradeRequired = true;
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "upgradePending" });
  assert.ok(en.upgradePending && zh.upgradePending);
  delete view.status.daemonUpgradeRequired;
  view.status.config.enabled = false; assert.equal(connectionPresentation(view).label, "disconnected");
});

test("delivery health reports daemon-wide pending and failed messages without exposing raw errors or claiming queued delivery succeeded", () => {
  const status = { attached: true, activeStreams: 0, localTurnSync: { pending: 2, failed: 1, lastError: "Loop local turn delivery returned HTTP 403" } };
  assert.deepEqual(syncDeliveryPresentation(status), { label: "deliveryFailed", pending: 2, failed: 1, reason: "deliveryAccess", alert: true });
  status.localTurnSync.lastError = "Loop local turn delivery returned HTTP 404";
  assert.equal(syncDeliveryPresentation(status).reason, "deliveryMissing");
  status.localTurnSync = { pending: 3, failed: 0, lastError: "temporary transport failure including secret text" };
  assert.equal(syncDeliveryPresentation({ ...status, serverConnection: { state: "disconnected" } }).reason, "deliveryOffline");
  assert.equal(syncDeliveryPresentation(status).label, "deliveryPending");
  assert.doesNotMatch(JSON.stringify(syncDeliveryPresentation(status)), /secret/);
  status.localTurnSync = { pending: 0, failed: 0, lastError: "journal unavailable" };
  assert.equal(syncDeliveryPresentation(status).label, "deliveryUnavailable");
  status.localTurnSync.lastError = "";
  assert.equal(syncDeliveryPresentation(status).label, "deliveryClear");
  assert.equal(syncDeliveryPresentation().label, "deliveryUnavailable");
  for (const key of ["deliveryTitle", "deliveryFailed", "deliveryPending", "deliveryOffline", "deliveryMissing", "deliveryAccess"] as const) assert.ok(en[key] && zh[key]);
});

test("LoopDshService exposes per-session message sync failures on syncError without poisoning connectionError", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-status-fault-domains-"));
  const service = new LoopDshService({
    stateDir: join(root, "state"),
    loopConfigDir: join(root, "loop"),
    autoDownloadBinary: false,
    fetchImpl: async () => new Response("rejected", { status: 403 }),
  });
  service.configStore.update(c => ({
    ...c,
    binding: { serverUrl: "https://loop.example", workspaceId: "ws", machineId: "mac", machineName: "Mac", agentId: "agent", agentName: "Agent", ownerMemberId: "owner", isSuperAgent: true },
  }));
  Object.defineProperty(service.localTurnSync, "lastSyncError", { configurable: true, get: () => "DSH session local could not sync to Loop: HTTP 403" });
  try {
    const status = await service.getStatus();
    assert.equal(status.connectionError, undefined);
    assert.equal(status.syncError, "DSH session local could not sync to Loop: HTTP 403");
  } finally {
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

type Node = { type: string | ((props: object) => Node); props: Record<string, unknown>; children: unknown[] };
const createElement = (type: Node["type"], props: Node["props"], ...children: unknown[]): Node => ({ type, props, children });

function loadPanel(host: object, globals: object = {}) {
  const bundle = readFileSync(new URL("../../dist/client.js", import.meta.url), "utf8");
  let panel!: (props: object) => Node;
  runInNewContext(bundle, { ...globals, window: { __ModuleLoader__: {
    load(module: { factory: (require: () => typeof host) => { LoopPanel: typeof panel } }) {
      panel = module.factory(() => host).LoopPanel;
    },
  } } });
  return panel;
}

function elements(node: Node): Node[] {
  if (typeof node.type === "function") return [node, ...elements(node.type(node.props))];
  return [node, ...node.children.flat().filter((child): child is Node =>
    !!child && typeof child === "object" && "type" in child).flatMap(elements)];
}

test("shipped Settings panel keeps browser sign-in primary, token input collapsed, and page consent separate", () => {
  let view: ConnectionView | undefined;
  const panel = loadPanel({
    createElement,
    useState(initial: unknown) { return [initial ?? view, () => {}]; },
    useRef(current: unknown) { return { current }; },
    useEffect() {},
  });
  for (const locale of [en, zh]) {
    const props = { t: (key: keyof typeof en) => locale[key], call: () => assert.fail("render initiated an RPC") };
    view = undefined;
    const form = elements(panel(props));
    const primary = form.find(node => node.type === "button" && node.children.includes(locale.login))!;
    assert.match(String(primary.props.className), /primary/);
    const disclosure = form.find(node => node.type === "details" && elements(node).some(child => child.children.includes(locale.useAccessToken)))!;
    assert.ok(form.indexOf(primary) < form.indexOf(disclosure));
    assert.ok(!disclosure.props.open);
    assert.ok(elements(disclosure).some(node => node.type === "input" && node.props.type === "password" && node.props.placeholder === "loop_at_..."));
    assert.ok(elements(disclosure).some(node => node.type === "button" && node.props.type === "submit"));
    assert.ok(elements(disclosure).some(node => node.children.includes(locale.accessTokenHelp)));
    view = { login: { phase: "connected" }, status: { bridgeConnected: true, daemonRunning: true, daemonReceipt: null,
      config: { schemaVersion: 3, autoDownloadBinary: false, sessionSyncModes: {}, binding: { serverUrl: "https://loop.example",
        workspaceId: "workspace", machineId: "machine", machineName: "Mac", agentName: "Agent", agentId: "agent", isSuperAgent: false } },
      bridgeStatus: { attached: true, activeStreams: 0, serverConnection: {
        state: "connected", serverUrl: "https://loop.example", workspaceId: "workspace" } },
    } };
    // The Settings page ticket handoff mounts only for a browser-consented Human.
    const hasPageHandoff = () => panel(props).children.some(node =>
      (node as Node | null)?.props?.grantId === "consented-grant");
    assert.ok(!hasPageHandoff());
    view.status.config.oauth = { clientId: "browser", pageUserId: "human", grantId: "consented-grant" };
    assert.ok(hasPageHandoff());
  }
});

test("Settings status polls restore the open token form on failure, localize its error, and close it on success", async () => {
  let poll!: () => void;
  const hooks: unknown[] = [];
  const effects: Array<() => void> = [];
  let cursor = 0;
  const panel = loadPanel({
    createElement,
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], (next: unknown) => { hooks[index] = next; }];
    },
    useRef(current: unknown) { return { current }; },
    useEffect(effect: () => void, deps: unknown[]) {
      const index = cursor++;
      const previous = hooks[index] as unknown[] | undefined;
      hooks[index] = deps;
      if (!previous || deps.some((dep, i) => dep !== previous[i])) effects.push(effect);
    },
  }, { AbortController, setInterval: (fn: () => void) => { poll = fn; } });

  const status: ConnectionView["status"] = { config: { schemaVersion: 3, autoDownloadBinary: false, sessionSyncModes: {}, loopServerUrl: "https://loop.example" },
    daemonRunning: false, daemonReceipt: null, bridgeConnected: false, bridgeStatus: null };
  let login: ConnectionView["login"] = { phase: "idle" };
  const props = { t: (key: keyof typeof en) => zh[key], call: async (endpoint: string) => {
    if (endpoint === "login-with-token") throw new Error("Rejected loop_at_test");
    assert.equal(endpoint, "status");
    return { status, login };
  } };
  function render() {
    cursor = 0;
    const nodes = elements(panel(props));
    hooks.length = cursor; // Drop the child form's hooks when a connecting poll unmounts it.
    for (const effect of effects.splice(0)) effect();
    return nodes;
  }
  async function refresh(next: ConnectionView["login"]) {
    login = next;
    poll();
    await new Promise(resolve => setImmediate(resolve));
    render();
    return render();
  }
  const disclosure = (nodes: Node[]) => nodes.find(node => node.type === "details");
  render();
  await new Promise(resolve => setImmediate(resolve));
  const initial = disclosure(render())!;
  (initial.props.onToggle as (event: object) => void)({ currentTarget: { open: true } });
  assert.equal(disclosure(render())?.props.open, true);
  const editToken = (value: string) => {
    const input = render().find(node => node.props?.type === "password")!;
    (input.props.onChange as (event: object) => void)({ currentTarget: { value } });
  };
  editToken("loop_at_test");
  const form = render().find(node => node.type === "form")!;
  (form.props.onSubmit as (event: object) => void)({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(render().find(node => node.props?.role === "alert")?.children, [zh.tokenLoginFailed]);
  editToken("loop_at_retry");
  assert.equal(render().find(node => node.props?.role === "alert"), undefined);
  assert.equal(disclosure(await refresh({ phase: "connecting" })), undefined);
  for (const error of ["tokenLoginFailed", en.tokenLoginFailed]) {
    const failed = await refresh({ phase: "error", error });
    assert.equal(disclosure(failed)?.props.open, true);
    assert.deepEqual(failed.find(node => node.props?.role === "alert")?.children, [zh.tokenLoginFailed]);
  }
  assert.equal(disclosure(await refresh({ phase: "connected" }))?.props.open, false);
});
