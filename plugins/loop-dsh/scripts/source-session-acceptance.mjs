#!/usr/bin/env node
/** Two real DSH roots, one real worker, exact native reply routing. */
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
const retireConfig = process.env.DSH_SOURCE_CONFIG_RETIRE === "1";
const daemonLog = retireConfig ? await realpath(process.env.DSH_SOURCE_DAEMON_LOG || "") : undefined;
if (daemonLog) assert.ok(daemonLog.startsWith(join(root, "logs") + "/"), "Read only the isolated acceptance daemon log");
const scripts = dirname(fileURLToPath(import.meta.url));
const json = async path => JSON.parse(await readFile(path, "utf8"));
const profile = process.env.DSH_SOURCE_PROFILE ? await realpath(process.env.DSH_SOURCE_PROFILE) : undefined;
if (profile) assert.ok(profile.startsWith(join(root, "runtime") + "/"));
const loopHome = profile ? join(profile, "loop") : join(root, "runtime/loop-home");
const config = await json(profile ? join(profile, "dsh/loop-dsh/config-v3.json") : join(root, "runtime/dsh-home/loop-dsh/config-v3.json"));
const account = await json(profile ? join(profile, "account.json") : join(root, "runtime/test-account.json"));
const fixture = await json(profile ? join(profile, "source-fixtures.json") : join(root, "runtime/business-fixtures.json"));
const discoverWorker = process.env.DSH_SOURCE_DISCOVER_WORKER_NAME === "1";
if (discoverWorker) assert.ok(fixture.worker?.name);
const server = `http://127.0.0.1:${process.env.DSH_BUSINESS_LOOP_PORT || "33429"}`;
assert.equal(config.loopServerUrl, server);
assert.equal(resolve(config.loopConfigDir), loopHome);
assert.equal(fixture.agentId, config.binding.agentId);
assert.equal(fixture.workspaceId, config.binding.workspaceId);
assert.ok(fixture.extendedReady && fixture.worker?.id && config.binding.isSuperAgent);
const workspace = fixture.workspaceId, agent = fixture.agentId;
const launchPath = profile ? join(profile, "dsh-launch-url.txt") : join(root, "runtime/dsh-launch-url.txt");
const launch = new URL((await readFile(launchPath, "utf8")).trim());
assert.equal(launch.protocol, "http:"); assert.equal(launch.hostname, "127.0.0.1");
assert.equal(launch.port, process.env.DSH_BUSINESS_DSH_PORT, "Require the exact isolated DSH port");
const exchange = await fetch(launch, { redirect: "manual" });
assert.equal(exchange.status, 303);
const cookie = exchange.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(cookie); await exchange.arrayBuffer();
const runId = `source-sessions-${Date.now()}-${randomUUID().slice(0, 8)}`;
const evidence = join(root, "evidence", runId);
await mkdir(evidence, { recursive: true, mode: 0o700 });
const report = { runId, status: "running", startedAt: new Date().toISOString(),
  verificationLevel: "real-model-dsh-exact-source", sessions: [], cases: [] };
const save = async () => writeFile(join(evidence, "report.private.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
async function nativeBindings() {
  const receipt = await json(join(loopHome, "dsh-daemon/run/daemon.json"));
  const url = new URL(receipt.baseURL);
  assert.equal(url.protocol, "http:"); assert.equal(url.hostname, "127.0.0.1");
  const response = await fetch(`${receipt.baseURL}/api/internal/runtimes/deepseek-harness/bindings?agentId=${agent}`, {
    headers: { "X-Loop-Control-Token": receipt.controlToken }, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  assert.ok(response.ok);
  return (await response.json()).bindings;
}
const api = async (path, body) => {
  const response = await fetch(`${server}/api/v1/workspaces/${workspace}${path}`, {
    method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${account.session.accessToken}`, "Content-Type": "application/json", "X-Workspace-Id": workspace },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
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
const waitFor = async (fn, timeout = 240000) => {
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
  const path = join(evidence, `${item.label}.initial-turn.private.json`);
  const env = { ...process.env, DSH_LAUNCH_URL_FILE: launchPath, DSH_SESSION_ID: item.sessionId,
    DSH_TEST_PROVIDER: "deepseek-official", DSH_TEST_MODEL: "deepseek-v4-pro", DSH_TEST_PROMPT: `${prompt}\n${BUSINESS_TOOL_GUIDANCE}`,
    DSH_TEST_COMPLETION_ONLY: "1", DSH_TEST_REPORT: path, DSH_TEST_TIMEOUT_MS: "300000" };
  delete env.DSH_BASE_URL; delete env.DSH_AUTH_COOKIE_FILE;
  const code = await new Promise((done, reject) => {
    const child = spawn(process.execPath, [join(scripts, "live-host-turn.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let bytes = 0; const discard = chunk => { bytes += chunk.length; if (bytes > (1 << 20)) child.kill("SIGTERM"); };
    child.stdout.on("data", discard); child.stderr.on("data", discard);
    child.once("error", reject); child.once("exit", done);
  });
  const turn = await json(path);
  assert.equal(code, 0, turn.error || `Source model driver exited ${code}`);
  assert.equal(turn.status, "passed");
  const calls = turn.events.filter(e => e.type === "tool/call");
  await auditBusinessTools(calls, item.cwd, { contextEvents: turn.events });
  if (discoverWorker) {
    const directory = calls.filter(call => {
      const args = typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
      return call.data.name === "loop_exec" && args.argv?.[0] === "workspace" && args.argv?.[1] === "list";
    }).flatMap(call => {
      const event = turn.events.find(e => e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === call.data.callId);
      return (event?.data?.message?.content || event?.data?.content || []).flatMap(block => {
        try { const result = JSON.parse(block.text); return result.exitCode === 0 ? JSON.parse(result.stdout).data?.agents || [] : []; } catch { return []; }
      });
    });
    assert.ok(directory.some(a => a.agentId === fixture.worker.id), "Name-based dispatch must discover the new workspace's actual worker");
    assert.ok(!directory.some(a => a.agentId === fixture.previousWorkspaceWorkerId), "The old workspace worker must not leak into this directory");
  }
  const sends = calls.filter(e => e.data.name === "mcp__loop__message_send").map(call => ({ call, args: typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments }));
  const targets = sends.filter(s => s.args.content === item.anchor).flatMap(anchor => {
    const accepted = turn.events.find(e => e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === anchor.call.data.callId);
    const resultText = (accepted?.data?.message?.content || accepted?.data?.content || []).map(c => c.text || "").join("\n");
    const target = resultText.match(/threadReplyTarget:\s*(\S+)/)?.[1];
    return target ? [target] : [];
  });
  // A native freshness hold is not a send. Require one actual acceptance after
  // the model reads the changed context, not necessarily its first attempt.
  assert.equal(targets.length, 1, "Require exactly one accepted native root message");
  const [target] = targets;
  const following = sends.filter(s => s.args.follow_replies === true);
  assert.ok(following.length, "Source must explicitly request native reply following");
  assert.ok(following.every(s => s.args.target === target), "Reply following must name this new root's returned target");
  item.replyTarget = target;
  item.turn = { path, sha256: createHash("sha256").update(await readFile(path)).digest("hex"), userSeq: turn.userSeq, endSeq: turn.endSeq };
  return turn;
}
const incoming = item => item.observer.events.filter(e => e.type === "user/message" && e.data.source?.kind === "loop-runtime");
// Fixture instructions may quote the expected result. Only a later delivery
// can be the worker callback; final assertions also verify its canonical author.
const fixtureInputs = new Set();
const replies = item => incoming(item).filter(e => !fixtureInputs.has(e.data.source?.clientInputId));
const text = event => JSON.stringify(event.data);
let descriptionFixture;
try {
  const channel = await api("/channels", { name: runId });
  report.channelId = channel.id; assert.ok(channel.id && channel.slug);
  for (const agentId of [agent, fixture.worker.id]) await api(`/channels/${channel.id}/members`, { agentId });
  for (const label of ["alpha", "beta"]) {
    const cwd = join(root, "workspaces", runId, label); await mkdir(cwd, { recursive: true });
    const { sessionId } = await rpc("session/create", { cwd });
    const item = { label, cwd, sessionId, anchor: `${runId}-${label}-topic`, reply: `${runId}-${label}-worker-result`, ack: `${runId}-${label}-local-ack` };
    item.observer = await observe(sessionId);
    report.sessions.push({ label, sessionId, cwd, anchor: item.anchor, reply: item.reply, ack: item.ack });
    item.report = report.sessions.at(-1);
    observers.at(-1).item = item;
  }
  assert.notEqual(report.sessions[0].sessionId, report.sessions[1].sessionId);
  await save();
  const items = observers.map(o => o.item);
  const turns = await Promise.allSettled(items.map(item => modelTurn(item,
    `你是本地源会话 ${item.label}。只通过本会话的Loop工具，以自己的Agent身份在频道 #${channel.slug} 发起一个真实协作话题。` +
    `先用 message_send 发一条无mention的根消息，正文严格为 ${item.anchor}。读取其返回的threadReplyTarget。` +
    (retireConfig
      ? `然后向这个准确的threadReplyTarget发送一次准备消息，正文严格为 source-ready-${item.label}，设置follow_replies:true，不要mention任何人。稍后主人会在这个话题里请worker回报结果。`
      : `然后向这个准确的threadReplyTarget发送一次协作正文，并设置follow_replies:true；` +
        (discoverWorker ? `先在当前Loop工作区目录找到名称严格为“${fixture.worker.name}”的Agent，使用目录返回的真实Agent ID构造结构化mention联系worker。` : `正文用结构化mention [@worker](/mentions/agent/${fixture.worker.id}) 联系worker。`) +
        `给worker的工作指令是：立即用message_send在同一回复串发一条结果，正文为“[@coordinator](/mentions/agent/${agent}) ${item.reply}”；只发一次，不要再转发，不要创建其他话题。`) +
    `完成委派后结束当前回合，不轮询、不sleep。以后这个源会话收到该worker的Loop回调时，只在本地最终回答 ${item.ack}，不要再次调用发送工具，不继续派工。` +
    `业务信息仅来自Loop工具；不要使用shell、文件、数据库或其他会话；禁止换身份。`)));
  for (let n = 0; n < turns.length; n++) {
    items[n].report.initialTurn = items[n].turn;
    if (turns[n].status === "rejected") throw turns[n].reason;
  }
  if (retireConfig) {
    const bindings = await nativeBindings();
    const sources = items.map(item => {
      const binding = bindings.find(b => b.dshSessionId === item.sessionId);
      assert.ok(binding?.loopScopeKey);
      const subscription = binding.replySubscriptions?.find(s => !s.pending && s.scopeType === "thread" && s.target === item.replyTarget);
      assert.ok(subscription?.scopeId);
      return { item, binding, subscription };
    });
    // An idle local turn correctly releases its local-admission lease. Admit a
    // real native callback first so this test retires a live dispatcher-owned
    // source Process, rather than assuming an idle local lease stays alive.
    for (const { item, subscription } of sources) {
      const marker = `${runId}-${item.label}-retirement-ready`;
      await api(`/scopes/${subscription.scopeId}/messages`, {
        content: `[@coordinator](/mentions/agent/${agent}) 配置切换准备：请只在当前DSH会话回答 ${marker}，不要发送Loop消息，也不要派工。`,
        clientMessageId: `${runId}-${item.label}-retirement-ready`,
      });
      await waitFor(() => {
        item.observer.check();
        const callbacks = incoming(item).filter(event => text(event).includes(marker));
        assert.equal(callbacks.length, 1, "Native retirement preparation must reach this exact source once");
        const end = item.observer.events.find(event => event.type === "turn/end" && event.seq > callbacks[0].seq);
        assert.equal(end?.data.reason?.kind, "completed");
        item.report.retirementPreparation = { inputSeq: callbacks[0].seq, endSeq: end.seq };
        return true;
      });
    }
    const before = (await readFile(daemonLog, "utf8")).length;
    // Use a reversible native launch input, not Team membership (an Agent may
    // already belong to a Team). The model receives no fixture credentials.
    const original = await api(`/agents/${agent}`);
    assert.ok(Number.isSafeInteger(original.descriptionRevision));
    descriptionFixture = { original: original.description || "",
      updated: `${original.description || ""}\nAcceptance configuration marker: ${runId}`.trim() };
    report.configurationRetirement = { agentId: agent, originalRevision: original.descriptionRevision,
      originalDescription: descriptionFixture.original, sources: [], restored: false };
    await save();
    const changed = await api(`/agents/${agent}/update`, {
      description: descriptionFixture.updated, descriptionRevision: original.descriptionRevision,
      idempotencyKey: `${runId}-configuration-change`,
    });
    assert.equal(changed.description, descriptionFixture.updated);
    assert.equal(changed.descriptionRevision, original.descriptionRevision + 1);
    report.configurationRetirement.updatedRevision = changed.descriptionRevision;
    await waitFor(async () => {
      const lines = (await readFile(daemonLog, "utf8")).slice(before).split("\n");
      for (const source of sources) {
        const line = lines.find(line => line.includes('msg="retiring live agent session"') &&
          line.includes(`session_key=${source.binding.loopScopeKey} `) && line.includes("reason=runtime_start_config_changed"));
        assert.ok(line, `${source.item.label}: require actual native configuration retirement before releasing the worker`);
        source.retirement = line;
      }
      return true;
    }, 120000);
    for (const { item, subscription, retirement } of sources) {
      report.configurationRetirement.sources.push({ sessionId: item.sessionId, scopeId: subscription.scopeId, retirement });
      // Work in the actual collaboration thread. An unrelated inbox would add
      // a conflicting native reply target, testing cross-target instructions
      // instead of recovery of this already-established source subscription.
      const release = await api(`/scopes/${subscription.scopeId}/messages`, {
        content: `[@worker](/mentions/agent/${fixture.worker.id}) 请立即用message_send在当前话题发一条结果，正文包含结果标记 ${item.reply}，并用结构化mention提及协调者Agent ID ${agent}。只发一次，然后结束，不再转发或创建话题。`,
        clientMessageId: `${runId}-${item.label}-release`,
      });
      assert.ok(release.id, "Keep the canonical fixture input separate from the worker's reply");
      fixtureInputs.add(release.id);
      item.report.releaseMessageId = release.id;
    }
    await save();
  }
  for (const item of items) {
    await waitFor(() => {
      item.observer.check();
      const matching = replies(item).filter(e => text(e).includes(item.reply));
      assert.equal(matching.length, 1, `${item.label}: require exactly one matching runtime input`);
      const callback = matching[0];
      const end = item.observer.events.find(e => e.type === "turn/end" && e.seq > callback.seq);
      assert.ok(end && end.data.reason?.kind === "completed", `${item.label}: callback must complete a real model turn`);
      const answers = item.observer.events.filter(e => e.type === "assistant/message" && e.seq > callback.seq && e.seq < end.seq);
      assert.ok(answers.some(e => text(e).includes(item.ack)), `${item.label}: real callback answer missing`);
      item.report.callback = { seq: callback.seq, source: callback.data.source, endSeq: end.seq };
      return true;
    });
  }
  // Keep both observers alive beyond completion to catch duplicate/late routing.
  await new Promise(r => setTimeout(r, 4000));
  for (const item of items) {
    const other = items.find(x => x !== item);
    item.observer.check();
    assert.equal(replies(item).filter(e => text(e).includes(item.reply)).length, 1);
    assert.equal(replies(item).filter(e => text(e).includes(other.reply)).length, 0, "Reply leaked to the other local root");
    const calls = item.observer.events.filter(e => e.type === "tool/call");
    await auditBusinessTools(calls, item.cwd, { contextEvents: item.observer.events });
    const bindingFile = await json(join(loopHome, "dsh-daemon/run/daemon.json"));
    const daemonURL = new URL(bindingFile.baseURL);
    assert.equal(daemonURL.protocol, "http:"); assert.equal(daemonURL.hostname, "127.0.0.1");
    const response = await fetch(`${bindingFile.baseURL}/api/internal/runtimes/deepseek-harness/bindings?agentId=${agent}`, {
      headers: { "X-Loop-Control-Token": bindingFile.controlToken }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    assert.ok(response.ok); const bindings = (await response.json()).bindings;
    const binding = bindings.find(b => b.dshSessionId === item.sessionId); assert.ok(binding);
    // Automatic conversation mapping and explicit collaboration follows can
    // coexist. Verify the exact requested destination, not the total number of
    // all thread subscriptions owned by this local source.
    const subscriptions = (binding.replySubscriptions || []).filter(s => !s.pending && s.scopeType === "thread" && s.target === item.replyTarget);
    assert.equal(subscriptions.length, 1);
    const messages = (await api(`/scopes/${subscriptions[0].scopeId}/messages?limit=100`)).messages;
    const actual = messages.filter(m => m.content.includes(item.reply) && m.authorProfile?.memberId === fixture.worker.memberId);
    assert.equal(actual.length, 1, "Worker result must exist exactly once with the worker's own identity");
    const firstWrites = messages.filter(m => m.authorProfile?.memberId === fixture.agentMemberId && m.seq < actual[0].seq);
    assert.equal(firstWrites.length, 1, "Native topic prepare must not add a placeholder body before the one real collaboration message");
    assert.ok(retireConfig ? firstWrites[0].content === `source-ready-${item.label}` : firstWrites[0].content.includes(`/mentions/agent/${fixture.worker.id}`));
    const roots = (await api(`/scopes/${channel.id}/messages?limit=100`)).messages.filter(m => m.content === item.anchor);
    assert.equal(roots.length, 1); assert.equal(roots[0].authorProfile?.memberId, fixture.agentMemberId);
    assert.equal(item.replyTarget, `#${channel.slug}:${roots[0].id.slice(0, 8)}`, "Returned reply target must derive from this canonical new root");
    assert.equal(subscriptions[0].target, item.replyTarget);
    // Human message readback carries its own scope. The canonical thread
    // endpoint below owns the parent channel/root relationship.
    assert.equal(actual[0].channelId, subscriptions[0].scopeId);
    const thread = await api(`/threads/${subscriptions[0].scopeId}`);
    assert.equal(thread.threadChannelId, subscriptions[0].scopeId);
    assert.equal(thread.parentChannelId, channel.id);
    assert.equal(thread.parentMessageId, roots[0].id);
    const callback = replies(item).find(e => text(e).includes(item.reply));
    assert.equal(callback.data.source.clientInputId, actual[0].id, "Callback must identify the canonical worker result, not another message with similar text");
    assert.equal(callback.data.source.agentId, binding.agentId);
    assert.equal(callback.data.source.loopScopeKey, binding.loopScopeKey);
    assert.equal(callback.data.source.sourceSessionReply?.scopeId, subscriptions[0].scopeId);
    assert.equal(callback.data.source.sourceSessionReply?.subscriptionGeneration, subscriptions[0].generation);
    assert.ok((binding.replyReceipts || []).some(r => r.inputId === actual[0].id && r.scopeId === subscriptions[0].scopeId && r.subscriptionGeneration === subscriptions[0].generation), "Native durable receipt must bind the same canonical reply to this source generation");
    item.report.canonical = { scopeId: subscriptions[0].scopeId, workerMessageId: actual[0].id, workerActor: actual[0].authorProfile, rootMessageId: roots[0].id };
    const eventPath = join(evidence, `${item.label}.events.private.json`);
    await writeFile(eventPath, JSON.stringify(item.observer.events, null, 2) + "\n", { mode: 0o600 });
    item.report.eventsPath = eventPath;
  }
  assert.notEqual(items[0].report.canonical.scopeId, items[1].report.canonical.scopeId);
  report.cases = ["new-topic-without-placeholder-message", "two-independent-local-root-sessions", "real-worker-native-mention-return", "exact-source-no-cross-talk", "one-callback-and-completed-model-turn-per-source", "worker-and-coordinator-retain-own-identity"].map(name => ({ name, status: "passed" }));
  if (retireConfig) report.cases.push({ name: "real-callback-after-native-configuration-retirement", status: "passed" });
  if (discoverWorker) report.cases.push({ name: "same-name-worker-discovered-and-dispatched-in-selected-workspace", status: "passed" });
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.message; process.exitCode = 1;
  for (const observer of observers) {
    await writeFile(join(evidence, `${observer.item?.label || observer.sessionId}.events.private.json`), JSON.stringify(observer.events, null, 2) + "\n", { mode: 0o600 });
    await rpc("session/cancel", { sessionId: observer.sessionId }).catch(() => {});
  }
} finally {
  if (descriptionFixture) {
    try {
      const current = await api(`/agents/${agent}`);
      if ((current.description || "") === descriptionFixture.updated) {
        const restored = await api(`/agents/${agent}/update`, {
          description: descriptionFixture.original, descriptionRevision: current.descriptionRevision,
          idempotencyKey: `${runId}-configuration-restore`,
        });
        assert.equal(restored.description || "", descriptionFixture.original);
        report.configurationRetirement.restoredRevision = restored.descriptionRevision;
      } else {
        assert.equal(current.description || "", descriptionFixture.original,
          "Agent description changed concurrently; do not overwrite another edit");
      }
      report.configurationRetirement.restored = true;
    } catch (error) {
      report.status = "failed"; process.exitCode = 1;
      report.cleanupError = error.message;
    }
  }
  for (const observer of observers) observer.socket.close();
  report.finishedAt = new Date().toISOString(); await save();
  console.log(JSON.stringify({ runId, status: report.status, cases: report.cases, report: join(evidence, "report.private.json"), error: report.error }));
}
