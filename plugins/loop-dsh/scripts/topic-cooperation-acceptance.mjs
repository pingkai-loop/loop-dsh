#!/usr/bin/env node
/** Real multi-owner discussion across independent DSH/Daemon profiles. Human APIs
 * prepare and verify fixtures; all discussion content comes from real models.
 * Requires DSH_BUSINESS_ROOT, DSH_BUSINESS_DSH_PORT, DSH_TOPIC_PEER_PROFILE. */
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
const runId = `topic-cooperation-${Date.now()}-${randomUUID().slice(0, 8)}`;
const evidence = join(root, "evidence", runId);
await mkdir(evidence, { recursive: true, mode: 0o700 });
const report = { runId, status: "running", startedAt: new Date().toISOString(),
  verificationLevel: "real-model-two-independent-daemons", sessions: [], cases: [] };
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
const text = event => JSON.stringify(event.data);
const plain = value => typeof value === "string" ? value : Array.isArray(value) ? value.map(plain).join("\n")
  : value && typeof value === "object" && value.type !== "reasoning" ? (value.text || "") + plain(value.content || []) : "";
const pass = async (name, evidence) => { report.cases.push({ name, status: "passed", evidence }); await save(); };
const rows = async (scope, options = {}) => {
  const result = await api(`/scopes/${scope}/messages?limit=100`, options);
  assert.ok(Array.isArray(result.messages) && !result.hasMore, "A bounded discussion must fit in the verified page");
  return result.messages;
};
async function taskIds(token) {
  const ids = [], seen = new Set(); let cursor;
  do {
    const page = await api("/tasks/workspace/browse", { method: "POST", token, body: { limit: 100, ...(cursor ? { cursor } : {}) } });
    assert.ok(Array.isArray(page.rows)); ids.push(...page.rows.map(r => r.id));
    if (!page.hasMore) break;
    assert.ok(page.nextCursor && !seen.has(page.nextCursor)); cursor = page.nextCursor; seen.add(cursor);
    assert.ok(seen.size < 100, "Bound fixture enumeration");
  } while (true);
  return [...new Set(ids)].sort();
}
async function agentToken(id) {
  const result = await api(`/internal/e2e/agents/${id}/auth-token`, { method: "POST", internal: true });
  assert.ok(result.accessToken); return result.accessToken;
}
try {
  assert.ok(process.env.DSH_TOPIC_PEER_PROFILE);
  const peerProfile = await realpath(process.env.DSH_TOPIC_PEER_PROFILE);
  assert.ok(peerProfile.startsWith(join(root, "runtime") + "/"));
  const peerConfig = await json(join(peerProfile, "dsh/loop-dsh/config-v3.json"));
  const peer = await json(join(peerProfile, "account.json"));
  const outsiders = await json(join(root, "runtime/business-peer-credentials.json"));
  let guest = peerConfig.binding;
  assert.equal(peerConfig.loopServerUrl, server); assert.equal(guest.workspaceId, workspace);
  assert.notEqual(guest.machineId, config.binding.machineId); assert.notEqual(guest.agentId, agent);
  assert.notEqual(guest.ownerMemberId, config.binding.ownerMemberId);
  const peerReceipt = await json(join(peerProfile, "loop/dsh-daemon/run/daemon.json"));
  assert.equal(new URL(peerReceipt.baseURL).hostname, "127.0.0.1");
  const peerState = await (await fetch(`${peerReceipt.baseURL}/api/internal/runtimes/deepseek-harness/status`, {
    headers: { "X-Loop-Control-Token": peerReceipt.controlToken }, signal: AbortSignal.timeout(10000),
  })).json();
  assert.equal(peerState.attached, true); assert.equal(peerState.serverConnection.state, "connected");
  const guestWorker = await api("/agents", { method: "POST", token: peer.session.accessToken, body: {
    name: `${runId}-guest`, machineId: guest.machineId, runtime: "deepseek-harness", model: "host-default",
    sessionMode: "conversation", isSuperAgent: false,
    description: "Independent owner's discussion participant. Contribute feedback using your own identity and the exact topic. End your turn while awaiting another participant; do not create Tasks for discussion-only requests.",
  }, statuses: [200, 201] });
  assert.ok(guestWorker.id && guestWorker.memberId); assert.equal(guestWorker.isSuperAgent, false);
  guest = { ...guest, agentId: guestWorker.id, memberId: guestWorker.memberId };
  report.peer = { agentId: guest.agentId, memberId: guest.memberId, ownerMemberId: guest.ownerMemberId,
    machineId: guest.machineId, daemonInstanceId: peerReceipt.instanceId, priorAcceptedInvite: peer.inviteId };
  const beforeTasks = { owner: await taskIds(account.session.accessToken), peer: await taskIds(peer.session.accessToken) };
  const channel = await api("/channels", { method: "POST", body: { name: runId, visibility: "private" }, statuses: [200, 201] });
  assert.ok(channel.id && channel.slug); report.channelId = channel.id;
  const workers = {};
  for (const role of ["author", "editor"]) {
    const worker = await api("/agents", { method: "POST", body: { name: `${runId}-${role}`, machineId: config.binding.machineId,
      runtime: "deepseek-harness", model: "host-default", sessionMode: "conversation", isSuperAgent: false,
      description: "Isolated real discussion participant. Read the exact topic and act in your own identity. Keep work and citations in that topic; do not create Tasks for a discussion-only request. If waiting for a peer, finish this turn and respond to their next mention." }, statuses: [200, 201] });
    assert.ok(worker.id && worker.memberId); workers[role] = { id: worker.id, memberId: worker.memberId };
    await api(`/channels/${channel.id}/members`, { method: "POST", body: { agentId: worker.id, visibility: "public" }, statuses: [200, 201, 204] });
  }
  report.workers = workers;
  await api(`/channels/${channel.id}/members`, { method: "POST", body: { agentId: agent, visibility: "public" }, statuses: [200, 201, 204] });
  await api(`/channels/${channel.id}/members`, { method: "POST", body: { userId: peer.session.user.id }, statuses: [200, 201, 204] });
  const foreignEnrollment = await api(`/channels/${channel.id}/members`, { method: "POST", body: { agentId: guest.agentId, visibility: "public" }, statuses: [403, 404], statusOnly: true });
  await api(`/channels/${channel.id}/members`, { method: "POST", token: peer.session.accessToken,
    body: { agentId: guest.agentId, visibility: "public" }, statuses: [200, 201, 204] });
  await pass("independent-owner-enrolls-own-agent-other-owner-denied", { foreignEnrollment, guestAgentId: guest.agentId });
  const items = [];
  for (const label of ["alpha", "beta"]) {
    const cwd = join(root, "workspaces", runId, label); await mkdir(cwd, { recursive: true });
    const { sessionId } = await rpc("session/create", { cwd });
    const item = { label, cwd, sessionId, anchor: `${runId}-${label}`, draft: `${label}-DRAFT`, review: `${label}-REVIEW`,
      feedback: `${label}-FEEDBACK`, revision: `${label}-REVISION`, ack: `${label}-SUMMARY` };
    item.observer = await observe(sessionId); item.observer.item = item;
    item.report = { label, cwd, sessionId, anchor: item.anchor }; report.sessions.push(item.report); items.push(item);
  }
  await save();
  const prompts = items.map(item => {
    const topic = item.label === "alpha" ? "雨后城市花园" : "星空下的山间小站";
    const participants = `作者 [@author](/mentions/agent/${workers.author.id})；编辑 [@editor](/mentions/agent/${workers.editor.id})；另一位主人的参与者 [@guest](/mentions/agent/${guest.agentId})。`;
    return `在频道 #${channel.slug} 建立一个纯讨论话题，请三位参与者协作写一段关于“${topic}”的原创文字。不要创建任务。先发无mention根消息，正文严格为 ${item.anchor}，取回threadReplyTarget。` +
      `然后向这个准确target发送协作要求，用follow_replies:true接收最终回复，提及三位参与者：${participants}` +
      `把下面的职责和完成条件完整传给他们，参与者用自己的工具、身份自主完成；每份阶段交付以对应标记作为首行标题，引用别人的标记不算再次交付：` +
      `作者先发一份带 ${item.draft} 标记的原创草稿，mention编辑和guest来评审。编辑在看到草稿后才发一次 ${item.review}，引用草稿完整消息ID并给出改进意见，mention作者。` +
      `guest在看到草稿后才发一次 ${item.feedback}，引用草稿ID并给出一条具体建议，mention作者。未见草稿时不要回复或等待占用回合，等作者后续mention。` +
      `作者收到编辑和guest两方意见后，才发唯一 ${item.revision} 修订稿，注明实际草稿、编辑意见和guest反馈的完整消息ID，在正文中体现双方建议，并mention协调者 Agent ID ${agent}。修订后各方结束，不重复评审或致谢。` +
      `所有消息只发这个话题，不写父频道或另一话题；收到重复消息时先检查自己已发内容。` +
      `你完成委派后结束当前回合，不调用本地wait_agent、不轮询。此后收到这个话题最终修订稿时，读取需要的上下文，只在本地总结修订稿和双方意见，包含 ${item.ack} 及最终修订消息的完整ID；不要再发送消息。`;
  });
  const initial = await Promise.allSettled(items.map((item, i) => modelTurn(item, prompts[i])));
  for (let i = 0; i < initial.length; i++) {
    items[i].report.initialTurn = items[i].turn;
    if (initial[i].status === "rejected") throw initial[i].reason;
  }
  const bindings = await nativeBindings();
  for (const item of items) {
    const binding = bindings.find(b => b.dshSessionId === item.sessionId);
    const subscription = binding?.replySubscriptions?.find(s => !s.pending && s.scopeType === "thread" && s.target === item.replyTarget);
    assert.ok(subscription?.scopeId); item.scopeId = subscription.scopeId; item.binding = binding;
    const initialRows = await rows(item.scopeId);
    const request = initialRows.find(m => m.authorProfile?.memberId === fixture.agentMemberId);
    assert.ok(request); const diagnostics = await api(`/messages/${request.id}/delivery`);
    for (const id of [workers.author.id, workers.editor.id, guest.agentId]) {
      const d = diagnostics.agents.find(a => a.agentId === id); assert.ok(d, `No delivery diagnostic for ${id}`);
      assert.equal(d.deliveryStatus, "targeted");
      assert.ok(request.content.includes(`/mentions/agent/${id}`));
    }
    item.report.request = { id: request.id, scopeId: item.scopeId, diagnostics };
  }
  await pass("both-topics-mention-both-workers-and-cross-owner-guest", items.map(i => i.report.request));
  const canonical = [];
  for (const item of items) {
    const proof = await waitFor(async () => {
      item.observer.check(); const messages = await rows(item.scopeId);
      // A reference to a prior delivery is not another delivery. Identify
      // the fixture's stage heading, including a heading after introductory
      // prose, rather than counting every occurrence of its label.
      const by = (who, marker) => messages.filter(m => m.messageType !== "runtime_notice" && m.authorProfile?.memberId === who &&
        m.content.split("\n").some(line => {
          const heading = line.trim().replace(/^[#>*_`\s]+/, "");
          return heading.startsWith(marker) && !/[\w-]/.test(heading.charAt(marker.length));
        }));
      const draft = by(workers.author.memberId, item.draft).filter(m => !m.content.includes(item.revision));
      const review = by(workers.editor.memberId, item.review), feedback = by(guest.memberId, item.feedback), revision = by(workers.author.memberId, item.revision);
      for (const [kind, array] of Object.entries({ draft, review, feedback, revision })) assert.equal(array.length, 1, `${item.label}: expected one ${kind}`);
      assert.ok(review[0].content.includes(draft[0].id), "Editor must cite the actual author's draft");
      assert.ok(feedback[0].content.includes(draft[0].id), "Peer must cite the actual author's draft");
      for (const ref of [draft[0], review[0], feedback[0]]) assert.ok(revision[0].content.includes(ref.id), "Revision must cite actual feedback and draft");
      assert.ok(revision[0].content.length > item.revision.length + 120);
      assert.ok(revision[0].content.includes(`/mentions/agent/${agent}`));
      const callbacks = incoming(item).filter(e => e.data.source.clientInputId === revision[0].id);
      assert.equal(callbacks.length, 1, "Final revision must push exactly once to its original local root");
      const end = item.observer.events.find(e => e.type === "turn/end" && e.seq > callbacks[0].seq && e.data.reason?.kind === "completed");
      assert.ok(end, "Original coordinator must complete its real callback turn");
      const answer = item.observer.events.filter(e => e.type === "assistant/message" && e.seq > callbacks[0].seq && e.seq < end.seq).map(e => plain(e.data.message?.content)).join("\n");
      assert.ok(answer.includes(item.ack) && answer.includes(revision[0].id), "Coordinator must summarize the actual final reference");
      return { label: item.label, scopeId: item.scopeId, draft: draft[0], review: review[0], feedback: feedback[0], revision: revision[0], callbackSeq: callbacks[0].seq, endSeq: end.seq, answer };
    });
    canonical.push(proof); item.report.canonical = proof; await save();
  }
  await pass("cross-review-and-cross-owner-feedback-referenced-in-revision", canonical.map(p => ({ draftId: p.draft.id, reviewId: p.review.id, feedbackId: p.feedback.id, revisionId: p.revision.id })));
  const beforeReplay = await rows(items[0].scopeId), revised = canonical[0].revision;
  assert.ok(revised.clientMessageId, "Replay uses the original Agent operation ID");
  const token = await agentToken(workers.author.id);
  const replay = await api(`/agents/${workers.author.id}/runtime/send`, { method: "POST", token, body: {
    target: items[0].replyTarget, content: revised.content, clientMessageId: revised.clientMessageId,
    freshness: { targetKey: items[0].scopeId, seenUpToSeq: Math.max(...beforeReplay.map(m => m.seq)) },
  } });
  const afterReplay = await rows(items[0].scopeId);
  assert.deepEqual(afterReplay.map(m => m.id), beforeReplay.map(m => m.id));
  await pass("identical-native-agent-http-retry-does-not-duplicate-revision", { messageId: revised.id, clientMessageId: revised.clientMessageId, replayKeys: Object.keys(replay) });
  await new Promise(r => setTimeout(r, 4000));
  const parent = await rows(channel.id);
  for (const item of items) {
    const own = canonical.find(p => p.label === item.label), other = canonical.find(p => p.label !== item.label);
    assert.equal(incoming(item).filter(e => e.data.source.clientInputId === own.revision.id).length, 1);
    assert.equal(incoming(item).filter(e => [other.draft.id, other.review.id, other.feedback.id, other.revision.id].includes(e.data.source.clientInputId)).length, 0);
    assert.equal(parent.filter(m => [own.draft.id, own.review.id, own.feedback.id, own.revision.id].includes(m.id)).length, 0);
    const denied = await api(`/scopes/${item.scopeId}/messages?limit=100`, { token: outsiders.b.session.accessToken, statuses: [403, 404], statusOnly: true });
    item.report.nonmemberStatus = denied;
    await auditBusinessTools(item.observer.events.filter(e => e.type === "tool/call"), item.cwd, { contextEvents: item.observer.events });
  }
  await pass("private-topic-parent-isolation-exact-push-and-coordinator-summary", items.map(i => ({ sessionId: i.sessionId, scopeId: i.scopeId, nonmemberStatus: i.report.nonmemberStatus })));
  assert.deepEqual(await taskIds(account.session.accessToken), beforeTasks.owner);
  assert.deepEqual(await taskIds(peer.session.accessToken), beforeTasks.peer);
  await pass("discussion-only-creates-zero-tasks", { ownerVisibleTaskCount: beforeTasks.owner.length, peerVisibleTaskCount: beforeTasks.peer.length });
  const guestToken = await agentToken(guest.agentId);
  for (const item of items) {
    const history = await api(`/agents/${guest.agentId}/runtime/history?scope_id=${encodeURIComponent(item.scopeId)}&limit=100`, { token: guestToken });
    assert.ok(history.messages.some(m => m.id === item.report.canonical.feedback.id), "The guest can read its actual contribution before removal");
  }
  // Public channel membership is managed by the channel's manager. Owning an
  // Agent authorizes its enrollment but does not grant channel administration.
  const ownerRemovalDenied = await api(`/channels/${channel.id}/members/agent/${guest.agentId}`, {
    method: "DELETE", token: peer.session.accessToken, statuses: [403, 404], statusOnly: true,
  });
  await api(`/channels/${channel.id}/members/agent/${guest.agentId}`, { method: "DELETE", statuses: [200, 204] });
  const removals = [];
  // Native scope history filters unreadable rows and can return an empty 200
  // page. The invariant is no readable content, not the old transport's 403.
  for (const scopeId of [channel.id, ...items.map(item => item.scopeId)]) {
    const history = await api(`/agents/${guest.agentId}/runtime/history?scope_id=${encodeURIComponent(scopeId)}&limit=100`, { token: guestToken });
    assert.deepEqual(history.messages, [], "Removal must revoke both parent and existing topic history");
    assert.equal(history.has_more, false);
    assert.notEqual(history.candidate_budget_exhausted, true);
    removals.push({ scopeId, messageCount: history.messages.length, hasMore: history.has_more });
  }
  await pass("removed-participant-loses-existing-topic-read-access", { ownerRemovalDenied, managerRemoved: true, history: removals });
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.message; process.exitCode = 1;
} finally {
  for (const observer of observers) {
    await writeFile(join(evidence, `${observer.item?.label || observer.sessionId}.events.private.json`), JSON.stringify(observer.events, null, 2) + "\n", { mode: 0o600 });
    observer.socket.close();
  }
  report.finishedAt = new Date().toISOString(); await save();
  console.log(JSON.stringify({ runId, status: report.status, cases: report.cases.map(c => ({ name: c.name, status: c.status })), report: join(evidence, "report.private.json"), error: report.error }));
}
