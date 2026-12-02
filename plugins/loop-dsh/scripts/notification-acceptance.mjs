#!/usr/bin/env node
/** Native own-Watch through real DSH tools, canonical Human controls and delivery.
 * Requires the isolated DSH_BUSINESS_ROOT and DSH_BUSINESS_DSH_PORT. */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { auditBusinessTools, BUSINESS_TOOL_GUIDANCE } from "./business-tool-audit.mjs";

assert.ok(process.env.DSH_BUSINESS_ROOT, "Use an explicit isolated acceptance root");
const root = await realpath(process.env.DSH_BUSINESS_ROOT);
const scripts = dirname(fileURLToPath(import.meta.url));
const json = async path => JSON.parse(await readFile(path, "utf8"));
const config = await json(join(root, "runtime/dsh-home/loop-dsh/config-v3.json"));
const account = await json(join(root, "runtime/test-account.json"));
const fixture = await json(join(root, "runtime/business-fixtures.json"));
const server = `http://127.0.0.1:${process.env.DSH_BUSINESS_LOOP_PORT || "33429"}`;
assert.equal(config.loopServerUrl, server);
assert.equal(resolve(config.loopConfigDir), join(root, "runtime/loop-home"));
assert.equal(fixture.agentId, config.binding.agentId);
assert.equal(fixture.workspaceId, config.binding.workspaceId);
assert.ok(fixture.extendedReady && fixture.worker?.id && config.binding.isSuperAgent);
const workspace = fixture.workspaceId, agent = fixture.agentId;
const launchPath = join(root, "runtime/dsh-launch-url.txt");
const launch = new URL((await readFile(launchPath, "utf8")).trim());
assert.equal(launch.protocol, "http:"); assert.equal(launch.hostname, "127.0.0.1");
assert.equal(launch.port, process.env.DSH_BUSINESS_DSH_PORT, "Require the exact isolated DSH port");
const exchange = await fetch(launch, { redirect: "manual" });
assert.equal(exchange.status, 303);
const cookie = exchange.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(cookie); await exchange.arrayBuffer();
const runId = `scope-notifications-${Date.now()}-${randomUUID().slice(0, 8)}`;
const evidence = join(root, "evidence", runId);
await mkdir(evidence, { recursive: true, mode: 0o700 });
const report = { runId, status: "running", startedAt: new Date().toISOString(),
  verificationLevel: "real-model-native-notification-lifecycle", sessions: [], cases: [] };
const save = async () => writeFile(join(evidence, "report.private.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
async function nativeBindings() {
  const receipt = await json(join(root, "runtime/loop-home/dsh-daemon/run/daemon.json"));
  const url = new URL(receipt.baseURL);
  assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1");
  const response = await fetch(`${receipt.baseURL}/api/internal/runtimes/deepseek-harness/bindings?agentId=${agent}`, {
    headers: { "X-Loop-Control-Token": receipt.controlToken }, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  assert.ok(response.ok);
  return (await response.json()).bindings;
}
const api = async (path, { method = "GET", body, token = account.session.accessToken, statuses = [200], internal = false, statusOnly = false } = {}) => {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  if (internal) assert.match(path, /^\/internal\/e2e\/agents\/agt_[\w-]+\/auth-token$/);
  const response = await fetch(server + (internal ? "" : `/api/v1/workspaces/${workspace}`) + path, {
    method, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", ...(internal ? {} : { Authorization: `Bearer ${token}`, "X-Workspace-Id": workspace }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(statuses.includes(response.status), `${method} ${path}: HTTP ${response.status}`);
  if (statusOnly) { await response.arrayBuffer(); return response.status; }
  return response.status === 204 ? null : response.json();
};
const rpc = async (method, request) => {
  const rpcId = randomUUID();
  const response = await fetch(new URL(`/api/${method}`, launch), { method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args: { request } } }) });
  assert.equal(response.status, 200); const envelope = await response.json();
  assert.equal(envelope.rpcId, rpcId);
  assert.equal(envelope.result?.ok, true, `${method}: ${envelope.result?.error?.message}`);
  return envelope.result.value;
};
const waitFor = async (fn, timeout = 600000) => {
  const end = Date.now() + timeout; let last;
  do { try { const result = await fn(); if (result) return result; } catch (error) { last = error; }
    await new Promise(r => setTimeout(r, 500));
  } while (Date.now() < end);
  throw last || new Error("Exact-source acceptance timed out");
};
const observers = [];
async function observe(sessionId) {
  const socket = new WebSocket(`${launch.origin.replace(/^http/, "ws")}/api/remote.mux`, { headers: { cookie } });
  const streamId = randomUUID(), events = []; let failure;
  const ready = new Promise((done, reject) => {
    socket.once("error", reject);
    socket.once("open", () => socket.send(JSON.stringify({ type: "open", streamId, endpoint: "session/follow", payload: { args: {
      request: { address: { kind: "session", sessionId }, maxMessages: 100, assistantStream: true },
    } } })));
    socket.on("message", raw => {
      try {
        const frame = JSON.parse(raw.toString()); if (frame.streamId !== streamId) return;
        if (frame.type === "error" || frame.type === "end") throw new Error(`Source observer ${frame.type}: ${JSON.stringify(frame.error || {})}`);
        if (frame.type !== "item") return;
        if (frame.value.type === "snapshot") done();
        if (frame.value.type === "event") events.push(frame.value.event);
      } catch (error) { failure = error; reject(error); }
    });
  });
  socket.on("error", error => { failure = error; });
  const observer = { sessionId, events, socket, check() { if (failure) throw failure; } };
  observers.push(observer);
  await Promise.race([ready, new Promise((_, reject) => { const t = setTimeout(() => reject(new Error("Source observer connection timed out")), 15000); t.unref(); })]);
  return observer;
}
async function modelTurn(item, prompt) {
  const path = join(evidence, `${item.label}.private-turn.json`);
  const env = { ...process.env, DSH_LAUNCH_URL_FILE: launchPath, DSH_SESSION_ID: item.sessionId,
    DSH_TEST_PROVIDER: "deepseek-official", DSH_TEST_MODEL: "deepseek-v4-pro",
    DSH_TEST_PROMPT: `${prompt}\n${BUSINESS_TOOL_GUIDANCE}`, DSH_TEST_COMPLETION_ONLY: "1",
    DSH_TEST_REPORT: path, DSH_TEST_TIMEOUT_MS: "300000" };
  delete env.DSH_BASE_URL; delete env.DSH_AUTH_COOKIE_FILE;
  const code = await new Promise((done, reject) => {
    const child = spawn(process.execPath, [join(scripts, "live-host-turn.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let bytes = 0; const consume = chunk => { bytes += chunk.length; if (bytes > (1 << 20)) child.kill("SIGTERM"); };
    child.stdout.on("data", consume); child.stderr.on("data", consume);
    child.once("error", reject); child.once("exit", done);
  });
  const turn = await json(path);
  report.sessions.push({ label: item.label, sessionId: item.sessionId, path, sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
  await save();
  assert.equal(code, 0, turn.error); assert.equal(turn.status, "passed");
  const calls = turn.events.filter(e => e.type === "tool/call" && e.seq > turn.userSeq && e.seq < turn.endSeq);
  await auditBusinessTools(calls, item.cwd, { contextEvents: turn.events });
  const notificationReads = calls.filter(c => c.data.name === "mcp__loop__notification_get").flatMap(call => {
    const result = turn.events.find(e => e.type === "tool/result" &&
      (e.data.callId ?? e.data.message?.toolCallId) === call.data.callId);
    const blocks = result?.data.message?.content ?? result?.data.content ?? [];
    return blocks.filter(b => b.type === "text").map(b => JSON.parse(b.text));
  });
  return { calls, notificationReads };
}
const argsOf = call => typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
const pass = async (name, proof) => { report.cases.push({ name, status: "passed", proof }); await save(); };
const inputs = observer => observer.events.filter(e => e.type === "user/message" && e.data.source?.kind === "loop-runtime");
async function callback(observer, message) {
  return waitFor(async () => {
    observer.check();
    const incoming = inputs(observer).filter(e => e.data.source.clientInputId === message.id);
    assert.equal(incoming.length, 1, "Exactly one callback to the original root");
    const end = observer.events.find(e => e.type === "turn/end" && e.seq > incoming[0].seq && e.data.reason?.kind === "completed");
    assert.ok(end);
    const answer = observer.events.filter(e => e.type === "assistant/message" && e.seq > incoming[0].seq && e.seq < end.seq)
      .flatMap(e => e.data.message?.content || []).filter(b => b.type === "text").map(b => b.text).join("\n");
    // The canonical input ID above establishes which update resumed this
    // source. Visible prose may paraphrase the test marker without changing
    // delivery semantics; require an actual completed, nonempty continuation.
    assert.ok(answer.trim(), "Real continuation must produce a visible reply");
    return { messageId: message.id, inputSeq: incoming[0].seq, endSeq: end.seq, answer };
  }, 240000);
}
try {
  const created = await api("/tasks", { method: "POST", body: { requestId: runId, owner: { type: "personal" }, tasks: [{ title: runId }] } });
  assert.equal(created.tasks?.length, 1); const task = created.tasks[0], scope = task.taskScopeId || task.id, target = "#" + scope;
  report.task = { id: task.id, scopeId: scope };
  const policy = async () => (await api(`/tasks/${task.id}/notification-policy`)).panel;
  const before = await policy(); assert.ok(before.self?.state);
  const send = async content => {
    const result = await api(`/scopes/${scope}/messages`, { method: "POST", body: { content, clientMessageId: randomUUID() }, statuses: [200, 201] });
    const message = result.message ?? result; assert.ok(message.id); return message;
  };
  const prior = await send(`${runId}-BEFORE 这是关注之前的历史消息。`);
  const cwd = join(root, "workspaces", runId); await mkdir(cwd, { recursive: true });
  const { sessionId } = await rpc("session/create", { cwd }); const observer = await observe(sessionId);
  const common = `此任务只是通知验收，不要执行或改变任务状态。后续收到这个任务的更新时，只在当前本地会话简短确认，并原样包含消息开头的标记，不再发送 Loop 消息，不创建其他任务。`;
  const { calls, notificationReads: watchedReads } = await modelTurn({ label: "watch", sessionId, cwd },
    `请在现有任务 ${target} 发送一条准备完成的消息，使用 follow_replies:true 把此任务的回复送回当前会话。然后使用原生通知能力读取并开启你自己的 Watch（auto-wake），再读回确认。${common}完成设置后结束当前回合。`);
  for (const name of ["message_send", "notification_get", "notification_set"]) assert.ok(calls.some(c => c.data.name === "mcp__loop__" + name), `Expected real native ${name}`);
  assert.ok(calls.some(c => c.data.name === "mcp__loop__notification_set" && argsOf(c).target === target && argsOf(c).wake_state === "auto-wake"));
  assert.ok(watchedReads.some(r => r.wakeState === "auto-wake"), "Native get must confirm the enabled Watch");
  const watched = await policy(); assert.deepEqual(watched.self, before.self, "Agent must not alter Human Watch");
  const own = watched.agents.find(a => a.agentId === agent); assert.equal(own?.agentMemberId, fixture.agentMemberId); assert.equal(own.wakeState, "auto-wake");
  const binding = (await nativeBindings()).find(b => b.dshSessionId === sessionId);
  assert.ok(binding?.replySubscriptions?.some(s => !s.pending && s.scopeId === scope && s.target === target));
  assert.equal(inputs(observer).filter(e => e.data.source.clientInputId === prior.id).length, 0);
  await pass("native-mcp-watch-canonical-own-agent-human-state-unchanged", { taskId: task.id, agentMemberId: own.agentMemberId, humanState: watched.self, priorMessageId: prior.id });
  const ordinary = await send(`${runId}-WATCHED 普通更新，没有 mention；请在本地确认此标记。`);
  assert.ok(!ordinary.content.includes("/mentions/"));
  const ordinaryProof = await callback(observer, ordinary);
  await pass("ordinary-task-update-wakes-exact-original-session", ordinaryProof);
  const unwatch = await modelTurn({ label: "unwatch", sessionId, cwd }, `现在把 ${target} 中你自己的通知改为 no-wake，并通过 notification_get 读回。保留原会话路由，也不要修改人的通知。${common}`);
  assert.ok(unwatch.calls.some(c => c.data.name === "mcp__loop__notification_set" && argsOf(c).wake_state === "no-wake"));
  assert.ok(unwatch.notificationReads.some(r => r.wakeState === "no-wake"));
  const disabled = await policy(); assert.equal(disabled.agents.find(a => a.agentId === agent)?.wakeState, "no-wake"); assert.deepEqual(disabled.self, before.self);
  const silent = await send(`${runId}-UNWATCHED 普通更新，不包含 mention。`);
  // Task history is canonical; generic channel/DM delivery diagnostics do
  // not expose Task messages. Verify the committed update and the actual
  // host inbox after a subsequent explicit mention completes.
  const history = await api(`/scopes/${scope}/messages?limit=100`);
  assert.ok(history.messages.some(m => m.id === silent.id && m.content === silent.content));
  const mentioned = await send(`${runId}-MENTION [@coordinator](/mentions/agent/${agent}) 请在本地确认此标记。`);
  const mentionProof = await callback(observer, mentioned);
  assert.equal(inputs(observer).filter(e => e.data.source.clientInputId === silent.id).length, 0);
  assert.equal(inputs(observer).filter(e => e.data.source.clientInputId === prior.id).length, 0);
  await pass("unwatch-stops-ordinary-wake-mention-still-delivers", { silentMessageId: silent.id, ...mentionProof });
  const restored = await api(`/tasks/${task.id}/notification-policy/agents/${agent}`, { method: "PUT", body: { wakeState: "auto-wake" } });
  assert.equal(restored.panel.agents.find(a => a.agentId === agent)?.wakeState, "auto-wake");
  const readback = await modelTurn({ label: "human-control-readback", sessionId, cwd }, `请读取 ${target} 的 notification_get；我刚通过 Loop 原有设置开启了你的 Watch，请报告实际状态。然后关闭自己的 Watch，清理这次验收。不要修改其他状态。`);
  assert.ok(readback.notificationReads.some(r => r.wakeState === "auto-wake"), "Native get must observe the existing Human control's change");
  const finalPolicy = await policy(); assert.equal(finalPolicy.agents.find(a => a.agentId === agent)?.wakeState, "no-wake"); assert.deepEqual(finalPolicy.self, before.self);
  await pass("existing-human-control-and-native-api-share-one-state", { humanWakeState: "auto-wake", finalAgentState: "no-wake" });
  await auditBusinessTools(observer.events.filter(e => e.type === "tool/call"), cwd, { contextEvents: observer.events });
  report.status = "passed";
} catch (error) { report.status = "failed"; report.error = error.message; process.exitCode = 1; }
finally {
  if (report.task) {
    try {
      const cleaned = await api(`/tasks/${report.task.id}/notification-policy/agents/${agent}`, {
        method: "PUT", body: { wakeState: "no-wake" },
      });
      assert.equal(cleaned.panel.agents.find(a => a.agentId === agent)?.wakeState, "no-wake");
      report.cleanup = { agentWatch: "no-wake", via: "Human fixture cleanup after acceptance" };
    } catch (error) {
      report.cleanupError = error.message; report.status = "failed"; process.exitCode = 1;
    }
  }
  for (const observer of observers) {
    await writeFile(join(evidence, `${observer.sessionId}.events.private.json`), JSON.stringify(observer.events, null, 2) + "\n", { mode: 0o600 });
    observer.socket.close();
  }
  report.finishedAt = new Date().toISOString(); await save();
  console.log(JSON.stringify({ runId, status: report.status, cases: report.cases.map(c => ({ name: c.name, status: c.status })), report: join(evidence, "report.private.json"), error: report.error }));
}
