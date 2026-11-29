import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { RuntimeBridge, type HostSessionAdapter, type SessionTurnRequest, type SessionOpenRequest, type RuntimeBridgeOptions } from "../src/runtime-bridge.js";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function waitUntil(predicate: () => boolean) {
  for (let n = 0; n < 200; n++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for runtime frames");
}
async function transportFixture(hostAdapter: HostSessionAdapter, resolveLocalTurnSync?: RuntimeBridgeOptions["resolveLocalTurnSync"]) {
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const frames: any[] = [];
  let socket: WebSocket;
  wss.on("connection", ws => {
    socket = ws;
    ws.on("message", raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "host.hello") ws.send(JSON.stringify({ type: "host.welcome", protocolVersion: 1, daemonInstanceId: "instance" }));
      else frames.push(frame);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const bridge = new RuntimeBridge({
    resolveReceipt: () => ({ schemaVersion: 1, desktopApiVersion: 2, instanceId: "instance", pid: process.pid, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, controlToken: "test" }),
    hostAdapter,
    resolveLocalTurnSync,
  });
  await bridge.connectOnce();
  const rpc = (id: string, method: string, params: Record<string, unknown>, streamId = "stream-1") => socket.send(JSON.stringify({
    type: "session.rpc", streamId, agentId: "agent-1", loopScopeKey: "scope-1", envelope: { jsonrpc: "2.0", id, method, params },
  }));
  const reply = (id: string) => frames.find(frame => frame.envelope?.id === id)?.envelope;
  const open = async (streamId = "stream-1") => {
    rpc(`init-${streamId}`, "initialize", { cwd: "/tmp/daemon-work", provider: "host-default", model: "host-default", reasoningEffort: "high" }, streamId);
    rpc(`open-${streamId}`, "session/open", { sessionId: "session-1", mode: "create" }, streamId);
    await waitUntil(() => Boolean(reply(`open-${streamId}`)));
    assert.ok(!reply(`open-${streamId}`).error);
  };
  return {
    bridge, frames, rpc, reply, open,
    eof: (streamId = "stream-1") => socket.send(JSON.stringify({ type: "session.eof", streamId })),
    close: async () => { await bridge.stop(); for (const ws of wss.clients) ws.terminate(); wss.close(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}
const prompt = (id: string, text = "hello") => ({ sessionId: "session-1", clientInputId: id, contentBlocks: [{ type: "text", text }] });

test("native per-stream workspace identity reaches host execution without using the plugin's selected workspace", async () => {
  const opened: Array<{ serverUrl?: string; workspaceId?: string }> = [];
  const fixture = await transportFixture({ async openSession(request) { opened.push(request); }, async runTurn() {} });
  try {
    fixture.rpc("identity-init", "initialize", { hostSessionOnly: true, serverUrl: "https://other-loop.example/prefix", workspaceId: "workspace-other" });
    fixture.rpc("identity-open", "session/open", { sessionId: "session-1", mode: "resume" });
    await waitUntil(() => Boolean(fixture.reply("identity-open")));
    assert.equal(opened[0]?.serverUrl, "https://other-loop.example/prefix");
    assert.equal(opened[0]?.workspaceId, "workspace-other");
  } finally { await fixture.close(); }
});

test("host-only streams install capabilities without accepting, reading or canceling model input", async () => {
  let opened = false;
  let touchedInput = false;
  const fixture = await transportFixture({
    async openSession(request) { opened = request.hostSessionOnly === true; },
    async runTurn() { touchedInput = true; },
    async getInputStatus() { touchedInput = true; return { status: "absent" }; },
    async cancelSession() { touchedInput = true; },
  });
  try {
    fixture.rpc("host-init", "initialize", { hostSessionOnly: true, cwd: "/tmp/daemon-work" });
    fixture.rpc("host-open", "session/open", { sessionId: "session-1", mode: "resume" });
    await waitUntil(() => Boolean(fixture.reply("host-open")));
    assert.equal(opened, true);
    assert.equal(fixture.bridge.getSessionContext("session-1")?.hostSessionOnly, true);
    fixture.rpc("host-prompt", "session/prompt", prompt("forbidden"));
    fixture.rpc("host-status", "session/input-status", { sessionId: "session-1", clientInputId: "private" });
    fixture.rpc("host-cancel", "session/cancel", { sessionId: "session-1", keepInbox: false });
    await waitUntil(() => Boolean(fixture.reply("host-cancel")) && Boolean(fixture.reply("host-status")));
    assert.match(fixture.reply("host-prompt").error.message, /only authorized subscribed replies/);
    assert.equal(fixture.reply("host-status").result.status, "absent");
    assert.equal(touchedInput, false);
    fixture.rpc("other-open", "session/open", { sessionId: "session-1", mode: "resume" }, "other-stream");
    await waitUntil(() => Boolean(fixture.reply("other-open")));
    assert.match(fixture.reply("other-open").error.message, /different runtime stream/);
  } finally { await fixture.close(); }
});

test("source-session reply frames require current identity and synced privacy, including changes during durable input discovery", async () => {
  let localOnlySessions: string[] = [];
  let releaseStatus: (() => void) | undefined;
  let opened: SessionOpenRequest | undefined;
  const accepted: SessionTurnRequest[] = [];
  const fixture = await transportFixture({ acceptsQueuedInputs: true,
    async openSession(request) { opened = request; }, async runTurn(request) { accepted.push(request); },
    async getInputStatus() { if (releaseStatus) await new Promise<void>(resolve => { releaseStatus = resolve; }); return { status: "absent" }; },
  }, () => ({ serverUrl: "https://loop.example", workspaceId: "workspace", agentId: "agent-1", localOnlySessions }));
  const sourceSessionReply = { scopeId: "topic-a", subscriptionGeneration: 1 };
  try {
    fixture.rpc("source-init", "initialize", { hostSessionOnly: true, serverUrl: "https://loop.example", workspaceId: "workspace" });
    fixture.rpc("source-open", "session/open", { sessionId: "session-1", mode: "resume" });
    await waitUntil(() => Boolean(fixture.reply("source-open")));
    fixture.rpc("source-ok", "session/prompt", { ...prompt("source-ok"), sourceSessionReply });
    await waitUntil(() => Boolean(fixture.reply("source-ok")));
    assert.equal(accepted.length, 1);
    assert.deepEqual(accepted[0].sourceSessionReply, sourceSessionReply);
    fixture.rpc("source-interrupt", "session/interrupt", { ...prompt("interruption"), sourceSessionReply });
    await waitUntil(() => Boolean(fixture.reply("source-interrupt")));
    assert.ok(fixture.reply("source-interrupt").error);
    releaseStatus = () => {};
    fixture.rpc("source-race", "session/prompt", { ...prompt("source-race"), sourceSessionReply });
    await tick(); await new Promise(resolve => setTimeout(resolve, 20));
    localOnlySessions = ["session-1"];
    releaseStatus!();
    await waitUntil(() => Boolean(fixture.reply("source-race")));
    assert.match(fixture.reply("source-race").error.message, /authorization changed/);
    assert.equal(accepted.length, 1);
    fixture.rpc("source-private", "session/prompt", { ...prompt("source-private"), sourceSessionReply });
    await waitUntil(() => Boolean(fixture.reply("source-private")));
    assert.ok(fixture.reply("source-private").error);
    const count = fixture.frames.length;
    assert.equal(opened?.onEvent?.({ type: "assistant/chunk", data: { text: "late private text" } }), -1);
    opened?.onInputSurfaced?.({ clientInputId: "source-ok", messageId: "old", eventSeq: 1 });
    opened?.onStatus?.("running"); opened?.onNotification?.("subagent.started", { private: "late metadata" });
    await tick(); await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fixture.frames.length, count + 1, "private sessions report liveness without releasing conversation content");
    assert.deepEqual(fixture.frames[count].envelope, { jsonrpc: "2.0", method: "session.status", params: { sessionId: "session-1", status: "running" } });
  } finally { releaseStatus?.(); await fixture.close(); }
});

test("resumeQueued carries no new content, rejects absent input and forwards only a durable exact reply", async () => {
  let status: "queued" | "absent" | "terminal" = "queued";
  const accepted: SessionTurnRequest[] = [];
  const fixture = await transportFixture({ acceptsQueuedInputs: true,
    async openSession() {}, async runTurn(request) { accepted.push(request); },
    async getInputStatus() { return status === "absent" ? { status } : { status, messageId: "durable-message", content: "original reply", ...(status === "terminal" ? { outcome: { kind: "completed" as const } } : {}) }; },
  }, () => ({ serverUrl: "https://loop.example", workspaceId: "workspace", agentId: "agent-1", localOnlySessions: [] }));
  const params = { sessionId: "session-1", clientInputId: "original-input", resumeQueued: true, sourceSessionReply: { scopeId: "topic-a", subscriptionGeneration: 1 } };
  try {
    fixture.rpc("init-source", "initialize", { hostSessionOnly: true, serverUrl: "https://loop.example", workspaceId: "workspace" });
    fixture.rpc("open-source", "session/open", { sessionId: "session-1", mode: "resume" });
    await waitUntil(() => Boolean(fixture.reply("open-source")));
    fixture.rpc("resume", "session/prompt", params);
    await waitUntil(() => Boolean(fixture.reply("resume")));
    assert.ok(!fixture.reply("resume").error);
    assert.equal(accepted.length, 1); assert.equal(accepted[0].text, "original reply"); assert.equal(accepted[0].messageId, "durable-message"); assert.equal(accepted[0].resumeQueued, true);
    fixture.rpc("replacement", "session/prompt", { ...params, contentBlocks: [{ type: "text", text: "replacement" }] });
    await waitUntil(() => Boolean(fixture.reply("replacement"))); assert.ok(fixture.reply("replacement").error);
    status = "absent"; fixture.rpc("absent", "session/prompt", params);
    await waitUntil(() => Boolean(fixture.reply("absent"))); assert.ok(fixture.reply("absent").error);
    status = "terminal"; fixture.rpc("terminal", "session/prompt", params);
    await waitUntil(() => Boolean(fixture.reply("terminal"))); assert.ok(!fixture.reply("terminal").error);
    assert.equal(accepted.length, 1, "completed input retries never wake another model turn");
  } finally { await fixture.close(); }
});

test("exact revoked-input cancellation still cleans its original identity after local privacy changes", async () => {
  const cancellations: unknown[] = []; let generic = 0;
  const fixture = await transportFixture({ async openSession() {}, async runTurn() {},
    async cancelSession() { generic++; },
    async cancelSourceSessionInput(sessionId, inputId, reply, identity) { cancellations.push({ sessionId, inputId, reply, identity: { agentId: identity.agentId, loopScopeKey: identity.loopScopeKey } }); return false; },
  }, () => ({ serverUrl: "https://loop.example", workspaceId: "workspace", agentId: "agent-1", localOnlySessions: ["session-1"] }));
  try {
    fixture.rpc("init-private", "initialize", { hostSessionOnly: true, serverUrl: "https://loop.example", workspaceId: "workspace" });
    fixture.rpc("open-private", "session/open", { sessionId: "session-1", mode: "resume" });
    await waitUntil(() => Boolean(fixture.reply("open-private")));
    fixture.rpc("cleanup", "session/cancel", { sessionId: "session-1", clientInputId: "revoked-input", sourceSessionReply: { scopeId: "old-scope", subscriptionGeneration: 7 }, keepInbox: true });
    await waitUntil(() => Boolean(fixture.reply("cleanup")));
    assert.deepEqual(fixture.reply("cleanup").result, { sessionId: "session-1", keepInbox: true });
    assert.equal(cancellations.length, 1); assert.equal(generic, 0);
    assert.deepEqual(cancellations[0], { sessionId: "session-1", inputId: "revoked-input", reply: { scopeId: "old-scope", subscriptionGeneration: 7 }, identity: { agentId: "agent-1", loopScopeKey: "scope-1" } });
  } finally { await fixture.close(); }
});

test("Bridge uses daemon cwd, coalesces pre-accept retries, and rejects changed-content retries", async () => {
  let executions = 0;
  let active: SessionTurnRequest | undefined;
  let finish = () => {};
  let opened: any;
  const fixture = await transportFixture({
    async openSession(request) { opened = request; },
    async runTurn(request) { executions++; active = request; await new Promise<void>(resolve => { finish = resolve; }); },
  });
  try {
    await fixture.open();
    assert.equal(opened.workDir, "/tmp/daemon-work");
    assert.equal(opened.reasoningEffort, "high");
    fixture.rpc("p1", "session/prompt", prompt("input-1"));
    fixture.rpc("p2", "session/prompt", prompt("input-1"));
    fixture.rpc("conflict", "session/prompt", prompt("input-1", "different"));
    await waitUntil(() => Boolean(fixture.reply("conflict")));
    assert.equal(executions, 1);
    assert.equal(fixture.reply("p1"), undefined);
    assert.equal(fixture.reply("p2"), undefined);
    assert.match(fixture.reply("conflict").error.message, /different content/);
    active!.onAccepted?.();
    active!.onInputSurfaced?.();
    await waitUntil(() => Boolean(fixture.reply("p1")) && Boolean(fixture.reply("p2")));
    assert.deepEqual(fixture.reply("p1").result, fixture.reply("p2").result);
    finish();
    await tick();
  } finally { finish(); await fixture.close(); }
});

test("Bridge never marks a failed enqueue surfaced and permits a same-id retry", async () => {
  let attempts = 0;
  const fixture = await transportFixture({
    async openSession() {},
    async runTurn(request) {
      attempts++;
      if (attempts === 1) throw new Error("DSH disk checkpoint failed");
      request.onAccepted?.();
      request.onInputSurfaced?.();
    },
  });
  try {
    await fixture.open();
    fixture.rpc("failure", "session/prompt", prompt("retry-1"));
    await waitUntil(() => Boolean(fixture.reply("failure")));
    assert.match(fixture.reply("failure").error.message, /checkpoint failed/);
    assert.equal(fixture.frames.some(frame => frame.envelope?.method === "session.input-surfaced"), false);
    fixture.rpc("retry", "session/prompt", prompt("retry-1"));
    await waitUntil(() => Boolean(fixture.reply("retry")));
    assert.equal(attempts, 2);
    assert.ok(fixture.reply("retry").result);
  } finally { await fixture.close(); }
});

test("Bridge reuses durable terminal input status after stream recreation", async () => {
  let runs = 0;
  const fixture = await transportFixture({
    async openSession() {},
    async getInputStatus(_session, id) { return id === "previous" ? { status: "terminal", messageId: "persisted-id", content: "hello", outcome: { kind: "turn", reason: { kind: "completed" } } } : { status: "absent" }; },
    async runTurn() { runs++; },
  });
  try {
    await fixture.open();
    fixture.eof();
    await fixture.open("replacement");
    fixture.rpc("replay", "session/prompt", prompt("previous"), "replacement");
    await waitUntil(() => Boolean(fixture.reply("replay")));
    assert.equal(fixture.reply("replay").result.messageId, "persisted-id");
    assert.equal(runs, 0);
    fixture.rpc("status", "session/input-status", { sessionId: "session-1", clientInputId: "previous" }, "replacement");
    await waitUntil(() => Boolean(fixture.reply("status")));
    assert.equal(fixture.reply("status").result.status, "terminal");
    assert.deepEqual(fixture.reply("status").result.outcome, { kind: "turn", reason: { kind: "completed" } });
  } finally { await fixture.close(); }
});

test("Stop prevents a delayed daemon receipt lookup from attaching a new socket", async () => {
  let deliver: (value: null) => void = () => {};
  const bridge = new RuntimeBridge({
    resolveReceipt: () => new Promise(resolve => { deliver = resolve; }),
    hostAdapter: { async openSession() {}, async runTurn() {} },
  });
  const connect = bridge.connectOnce();
  await bridge.stop();
  deliver(null);
  await assert.rejects(connect, /stopped/);
  assert.equal(bridge.isConnected, false);
});

test("Interrupt runs before queued follow-ups", async () => {
  const order: string[] = [];
  let release = () => {};
  const fixture = await transportFixture({
    async openSession() {},
    async runTurn(request) {
      order.push(request.clientInputId);
      request.onAccepted?.();
      request.onInputSurfaced?.();
      if (request.clientInputId === "active") {
        await new Promise<void>(resolve => {
          release = resolve;
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
    },
  });
  try {
    await fixture.open();
    fixture.rpc("active", "session/prompt", prompt("active"));
    await waitUntil(() => Boolean(fixture.reply("active")));
    fixture.rpc("followup", "session/prompt", prompt("followup"));
    fixture.rpc("interrupt", "session/interrupt", prompt("interrupt"));
    await waitUntil(() => Boolean(fixture.reply("followup")));
    assert.deepEqual(order, ["active", "interrupt", "followup"]);
  } finally { release(); await fixture.close(); }
});

test("Retrying an input cancelled before acceptance returns a terminal error", async () => {
  let release = () => {};
  const fixture = await transportFixture({
    async openSession() {},
    async runTurn(request) {
      request.onAccepted?.();
      await new Promise<void>(resolve => { release = resolve; request.signal.addEventListener("abort", () => resolve(), { once: true }); });
    },
  });
  try {
    await fixture.open();
    fixture.rpc("active", "session/prompt", prompt("active"));
    await waitUntil(() => Boolean(fixture.reply("active")));
    fixture.rpc("queued", "session/prompt", prompt("queued"));
    fixture.rpc("cancel", "session/cancel", { sessionId: "session-1", keepInbox: false });
    await waitUntil(() => Boolean(fixture.reply("queued")));
    fixture.rpc("retry", "session/prompt", prompt("queued"));
    await waitUntil(() => Boolean(fixture.reply("retry")));
    assert.equal(fixture.reply("retry").error.code, -32800);
  } finally { release(); await fixture.close(); }
});

test("Stop joins a detached stream's delayed session setup and disposes it after completion", async () => {
  let finishOpen!: () => void;
  let opening = false;
  const order: string[] = [];
  const fixture = await transportFixture({
    async openSession() {
      opening = true;
      await new Promise<void>(resolve => { finishOpen = resolve; });
      order.push("opened");
    },
    async closeSession() { order.push("closed"); },
    async runTurn() {},
  });
  try {
    fixture.rpc("open-delayed", "session/open", { sessionId: "session-1", mode: "create" });
    await waitUntil(() => opening);
    fixture.eof();
    await tick();
    let stopped = false;
    const stop = fixture.bridge.stop().then(() => { stopped = true; });
    await tick();
    assert.equal(stopped, false);
    finishOpen();
    await stop;
    assert.deepEqual(order, ["opened", "closed"]);
    assert.equal(fixture.bridge.getSessionContext("session-1"), undefined);
    assert.equal(fixture.reply("open-delayed"), undefined);
  } finally { finishOpen?.(); await fixture.close(); }
});
