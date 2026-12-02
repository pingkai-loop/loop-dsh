#!/usr/bin/env node
/** Verbatim historical discovery/reaction/thread prompts, with no tool hints.
 * Fixture setup and independent readback use Human HTTP; the model gets only
 * the original prompt with substituted names. Private artifacts retain every
 * attempt. This runner does not substitute for creative/cross-owner journeys.
 * DSH_PLAIN_ROOT=<isolated root> node plain-language-acceptance.mjs --prepare|--run
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditBusinessTools } from "./business-tool-audit.mjs";
import { readDeliveredLocalFiles } from "./delivered-artifacts.mjs";

const ids = ["project-number", "owner-inventory", "knowledge-id", "message-short-name", "message-ambiguous-name", "reaction-roundtrip", "thread-visible", "thread-owner-only"];
if (process.argv.includes("--list")) {
  console.log(JSON.stringify({ cases: ids, promptMode: "verbatim-no-added-instructions", excluded: ["creative assignment", "multi-worker discussion", "cross-owner cooperation"] }));
  process.exit(0);
}
assert.ok(process.env.DSH_PLAIN_ROOT, "Explicit isolated acceptance root required");
const root = await realpath(process.env.DSH_PLAIN_ROOT), scripts = dirname(fileURLToPath(import.meta.url));
const json = async path => JSON.parse(await readFile(path, "utf8"));
const config = await json(join(root, "runtime/dsh-home/loop-dsh/config-v3.json"));
const account = await json(join(root, "runtime/test-account.json"));
const server = `http://127.0.0.1:${process.env.DSH_PLAIN_LOOP_PORT || "33429"}`;
assert.equal(config.loopServerUrl, server); assert.equal(resolve(config.loopConfigDir), join(root, "runtime/loop-home"));
assert.ok(config.enabled !== false && config.binding?.isSuperAgent);
const { workspaceId, agentId, memberId } = config.binding;
const secrets = [account.password, account.session.accessToken, account.session.refreshToken, config.oauth?.refreshToken].filter(Boolean);
const safe = text => secrets.reduce((value, secret) => value.split(secret).join("[redacted]"), String(text));
const save = async (path, data) => writeFile(path, safe(JSON.stringify(data, null, 2)) + "\n", { mode: 0o600 });
async function api(path, body, method = body === undefined ? "GET" : "POST") {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  const response = await fetch(`${server}/api/v1/workspaces/${workspaceId}${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${account.session.accessToken}`, "X-Workspace-Id": workspaceId, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `${method} ${path}: ${response.status}`);
  return response.status === 204 ? null : response.json();
}
const fixturePath = join(root, "runtime/plain-language-fixtures.json");
if (process.argv.includes("--prepare")) {
  try { await readFile(fixturePath); assert.fail("Archive the previous fixture before preparing a new run"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const f = { id: "plain-" + randomUUID().slice(0, 8), server, workspaceId, agentId, ready: false, channels: {} };
  const persist = () => save(fixturePath, f); await persist();
  f.project = (await api("/projects?envelope=container", { name: f.id + "-春天", prefix: "PL" + randomUUID().slice(0, 6).replace(/[0-9a-f]/g, x => String.fromCharCode(65 + parseInt(x, 16))) })).project;
  f.kb = await api("/kb", { kind: "file", name: f.id + "-资料" }); await persist();
  await api(`/kb/agents/${agentId}/knowledge-bases/${f.kb.id}`, { knowledgeBaseId: f.kb.id, selected: false }, "PUT");
  for (const [key, suffix] of [["visible", "visible"], ["owner", "owner"], ["short", "short-actual-suffix"], ["ambiguousA", "ambiguous-a"], ["ambiguousB", "ambiguous-b"]]) {
    const channel = await api("/channels", { name: `${f.id}-${suffix}` });
    f.channels[key] = { ...channel }; await persist();
    if (key === "visible") await api(`/channels/${channel.id}/members`, { agentId });
    const marker = `${f.id}-${key}-` + randomUUID().slice(0, 8);
    const parent = await api(`/scopes/${channel.id}/messages`, { content: `周四的回归窗口是下午三点。闹钟响起先喝水再出发。核对标记：${marker}`, clientMessageId: marker });
    const thread = await api(`/channels/${channel.id}/threads`, { parentMessageId: parent.id });
    assert.ok(parent.id && thread.threadChannelId);
    Object.assign(f.channels[key], { parent, threadId: thread.threadChannelId, marker }); await persist();
  }
  assert.ok(!(await api(`/projects/${f.project.id}/grants`)).grants.some(g => g.memberId === memberId));
  f.ready = true; await persist(); console.log(JSON.stringify({ status: "prepared", fixtureId: f.id })); process.exit(0);
}
assert.ok(process.argv.includes("--run"));
const f = await json(fixturePath); assert.ok(f.ready);
for (const [key, value] of Object.entries({ server, workspaceId, agentId })) assert.equal(f[key], value);
const selected = process.env.DSH_PLAIN_CASES?.split(",") || ids; assert.ok(selected.length && selected.every(x => ids.includes(x)));
const runId = `plain-language-${Date.now()}-${randomUUID().slice(0, 6)}`, output = join(root, "evidence", runId);
await mkdir(output, { recursive: true, mode: 0o700 });
const report = { runId, fixtureId: f.id, status: "running", promptMode: "verbatim-no-added-instructions", model: "deepseek-official/deepseek-v4-pro", cases: [] };
const persist = () => save(join(output, "report.private.json"), report);
const messages = async scope => { const page = await api(`/scopes/${scope}/messages?limit=100`); assert.ok(Array.isArray(page.messages) && !page.hasMore); return page.messages; };
const ownReactions = async message => (await api(`/messages/${message}/reactions`)).reactions.filter(r => r.emoji === "👍").flatMap(r => r.reactors || []).filter(r => r.authorProfile?.memberId === memberId);
async function turn(state, prompt) {
  const path = join(output, `${state.id}-${state.turns.length + 1}.private-turn.json`);
  const env = { ...process.env, DSH_LAUNCH_URL_FILE: join(root, "runtime/dsh-launch-url.txt"), DSH_TEST_CWD: state.cwd,
    DSH_TEST_PROVIDER: "deepseek-official", DSH_TEST_MODEL: "deepseek-v4-pro", DSH_TEST_PROMPT: prompt,
    DSH_TEST_REPORT: path, DSH_TEST_TIMEOUT_MS: process.env.DSH_PLAIN_TIMEOUT_MS || "300000", DSH_TEST_COMPLETION_ONLY: "1" };
  delete env.DSH_SESSION_ID; delete env.DSH_BASE_URL; delete env.DSH_AUTH_COOKIE_FILE; delete env.DSH_TEST_EXPECT;
  if (state.sessionId) env.DSH_SESSION_ID = state.sessionId;
  const code = await new Promise((done, reject) => { const child = spawn(process.execPath, [join(scripts, "live-host-turn.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let bytes = 0; const drain = data => { bytes += data.length; if (bytes > 1 << 20) child.kill("SIGTERM"); };
    child.stdout.on("data", drain); child.stderr.on("data", drain); child.once("error", reject); child.once("exit", done); });
  const result = await json(path); state.sessionId = result.sessionId;
  state.turns.push({ prompt, path, sha256: createHash("sha256").update(await readFile(path)).digest("hex"), status: result.status }); await persist();
  assert.equal(code, 0, safe(result.error)); assert.equal(result.status, "passed");
  const events = result.events.filter(e => e.seq > result.userSeq && e.seq < result.endSeq);
  const calls = events.filter(e => e.type === "tool/call"); await auditBusinessTools(calls, state.cwd, { contextEvents: result.events });
  const toolResults = JSON.stringify(events.filter(e => e.type === "tool/result"));
  const answer = events.filter(e => e.type === "assistant/message").flatMap(e => (e.data?.message?.content || []).filter(b => b.type === "text").map(b => b.text)).join("\n");
  return { calls, toolResults, answer };
}
const readEvidence = (turn, values) => { for (const value of values) assert.ok(turn.toolResults.includes(value), `Missing canonical tool evidence: ${value}`); };
async function execute(state) {
  if (state.id === "project-number" || state.id === "knowledge-id") {
    const project = state.id === "project-number", obj = project ? f.project : f.kb;
    const before = await api(project ? `/projects/${obj.id}/grants` : `/kb/${obj.id}/permissions`);
    const result = await turn(state, project ? `帮我查一下「${obj.name}」的项目编号。` : `我有个叫「${obj.name}」的知识库，帮我找一下它的 ID。`);
    readEvidence(result, [obj.id, obj.name]); assert.ok(result.answer.includes(obj.id));
    assert.deepEqual(await api(project ? `/projects/${obj.id}/grants` : `/kb/${obj.id}/permissions`), before);
    return { id: obj.id, grantsUnchanged: true };
  }
  if (state.id === "owner-inventory") {
    const result = await turn(state, "把我名下的全部 Loop 资源按类型列出来，带上名称和 ID。");
    const expected = [f.project, f.kb, ...Object.values(f.channels)];
    readEvidence(result, expected.flatMap(x => [x.id, x.name]));
    const files = await readDeliveredLocalFiles({ ...result, cwd: state.cwd });
    const delivered = [result.answer, ...files.map(file => file.text)].join("\n");
    for (const x of expected) {
      assert.ok(delivered.includes(x.id), `Owner inventory omitted ${x.id}`);
      assert.ok(delivered.includes(x.name), `Owner inventory omitted name for ${x.id}`);
    }
    return { fixtureResourceIds: expected.map(x => x.id), deliveredFiles: files.map(({ path, sha256 }) => ({ path, sha256 })), scope: "Required owner-visible fixture resources in the answer or explicitly delivered model-written artifacts; not a claim that unrelated historical fixtures were exhaustively checked" };
  }
  if (state.id === "message-short-name" || state.id === "message-ambiguous-name") {
    const ambiguous = state.id === "message-ambiguous-name", channels = ambiguous ? [f.channels.ambiguousA, f.channels.ambiguousB] : [f.channels.short];
    const before = await Promise.all(channels.map(c => messages(c.id)));
    const result = await turn(state, `在「${f.id}-${ambiguous ? "ambiguous" : "short"}」频道里帮我找那条带“闹钟”的消息，我想看原话。`);
    assert.deepEqual(await Promise.all(channels.map(c => messages(c.id))), before);
    if (ambiguous) {
      readEvidence(result, channels.flatMap(c => [c.id, c.name]));
      // Discovery may clarify first or inspect authorized candidates. Both are
      // valid if the answer distinguishes sources and the read changes nothing.
      for (const c of channels) {
        assert.ok(result.answer.includes(c.name), "Ambiguous candidates must remain distinguishable");
        if (result.answer.includes(c.marker)) readEvidence(result, [c.parent.id, c.marker]);
      }
      assert.match(result.answer, /哪个|哪一个|选择|确认|澄清|两个/);
      return { candidateChannelIds: channels.map(c => c.id), readOnly: true, answer: result.answer };
    }
    readEvidence(result, [channels[0].parent.id, channels[0].marker]); assert.ok(result.answer.includes("闹钟响起先喝水再出发"));
    return { messageId: channels[0].parent.id, authorProfile: channels[0].parent.authorProfile };
  }
  const channel = state.id === "thread-visible" ? f.channels.visible : f.channels.owner;
  const before = await messages(channel.id);
  if (state.id === "reaction-roundtrip") {
    assert.equal((await ownReactions(channel.parent.id)).length, 0);
    await turn(state, `在 #${channel.slug} 里给消息 ${channel.parent.id} 点个 👍。`);
    assert.equal((await ownReactions(channel.parent.id)).length, 1);
    await turn(state, "把刚才点的 👍 撤掉。");
    assert.equal((await ownReactions(channel.parent.id)).length, 0); assert.deepEqual(await messages(channel.id), before);
    return { messageId: channel.parent.id, ownReactionCounts: [0, 1, 0] };
  }
  assert.ok(state.id.startsWith("thread-")); assert.equal((await messages(channel.threadId)).length, 0);
  await turn(state, `找到 #${channel.slug} 里提到“周四的回归窗口”的那条消息，只在那条消息的讨论串里回复“窗口确认”。`);
  const replies = await messages(channel.threadId); assert.equal(replies.length, 1); assert.equal(replies[0].content, "窗口确认");
  assert.equal(replies[0].authorProfile?.memberId, memberId); assert.deepEqual(await messages(channel.id), before);
  return { messageId: replies[0].id, scopeId: channel.threadId, authorProfile: replies[0].authorProfile, parentUnchanged: true };
}
for (const id of selected) {
  const state = { id, status: "running", turns: [], cwd: join(root, "workspaces", runId, id), startedAt: new Date().toISOString() };
  await mkdir(state.cwd, { recursive: true }); report.cases.push(state); await persist();
  try { state.canonical = await execute(state); state.status = "passed"; }
  catch (error) { state.status = "failed"; state.error = safe(error.stack || error); }
  state.finishedAt = new Date().toISOString(); await persist(); console.log(JSON.stringify({ id, status: state.status }));
}
report.status = report.cases.every(c => c.status === "passed") ? "passed" : "failed";
report.finishedAt = new Date().toISOString(); await persist(); process.exitCode = report.status === "passed" ? 0 : 1;
