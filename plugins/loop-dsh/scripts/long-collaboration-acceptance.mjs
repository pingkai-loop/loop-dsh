#!/usr/bin/env node
/** Historical song/project-poem journeys. Setup/verification uses Human APIs;
 * all task, project and artifact business work is performed by real DSH models.
 * DSH_LONG_ROOT=<isolated root> node long-collaboration-acceptance.mjs --prepare|--run|--list
 * Never run alongside business acceptance's owner-DM snapshot assertions.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { auditBusinessTools, BUSINESS_TOOL_GUIDANCE } from "./business-tool-audit.mjs";

const cases = ["original-song-assignment", "original-project-poem"];
const verbatim = process.env.DSH_LONG_PROMPT_MODE === "verbatim";
if (process.argv.includes("--list")) {
  console.log(JSON.stringify({ cases: cases.map(id => ({ id, executable: true, status: "not-run" })),
    limits: ["Native project list is bounded, not cursor-paged; workspace Agent directory pagination is checked separately.", "Human direct KB selection changes are fixture authority transitions; not an Agent grant API claim."] }));
  process.exit(0);
}
assert.ok(process.argv.includes("--prepare") || process.argv.includes("--run"));
assert.ok(process.env.DSH_LONG_ROOT, "Explicit isolated root required");
const root = await realpath(process.env.DSH_LONG_ROOT);
const scripts = dirname(fileURLToPath(import.meta.url));
const json = async path => JSON.parse(await readFile(path, "utf8"));
const configPath = join(root, "runtime/dsh-home/loop-dsh/config-v3.json");
const config = await json(configPath), account = await json(join(root, "runtime/test-account.json"));
const server = `http://127.0.0.1:${process.env.DSH_LONG_LOOP_PORT || "33429"}`;
assert.equal(config.loopServerUrl, server); assert.equal(resolve(config.loopConfigDir), join(root, "runtime/loop-home"));
assert.notEqual(config.enabled, false); assert.equal(config.binding?.isSuperAgent, true);
const { workspaceId, agentId, memberId: agentMemberId, machineId } = config.binding;
const owner = account.workspaces.find(x => x.id === workspaceId); assert.ok(owner?.memberId && account.session.accessToken);
const secrets = [account.password, account.session.accessToken, account.session.refreshToken, config.oauth?.refreshToken].filter(Boolean);
const safe = value => secrets.reduce((s, x) => s.split(x).join("[redacted]"), String(value));
const save = async (path, value) => writeFile(path, safe(JSON.stringify(value, null, 2)) + "\n", { mode: 0o600 });
const hash = value => createHash("sha256").update(value).digest("hex");
async function api(path, { method = "GET", body, token = account.session.accessToken, statuses = [200], internal = false, includeStatus = false } = {}) {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  if (internal) assert.match(path, /^\/internal\/e2e\/agents\/agt_[\w-]+\/auth-token$/);
  const response = await fetch(server + (internal ? "" : `/api/v1/workspaces/${workspaceId}`) + path, { method, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", ...(internal ? {} : { Authorization: `Bearer ${token}`, "X-Workspace-Id": workspaceId }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await response.text(); let value; try { value = raw ? JSON.parse(raw) : null; } catch { value = null; }
  assert.ok(statuses.includes(response.status), `${method} ${path}: ${response.status} ${safe(raw.slice(0, 500))}`);
  return includeStatus ? { status: response.status, value } : value;
}
const fixturePath = join(root, "runtime/long-collaboration-fixtures.json");
if (process.argv.includes("--prepare")) {
  let f; try { f = await json(fixturePath); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (f) { assert.ok(process.argv.includes("--resume-prepare") && !f.ready); assert.equal(f.agentId, agentId); assert.equal(f.workspaceId, workspaceId); }
  f ||= { id: `long-${Date.now()}-${randomUUID().slice(0, 6)}`, server, workspaceId, agentId, agentMemberId, ready: false, workers: {} };
  const persist = () => save(fixturePath, f); await persist();
  f.board ||= await api("/channels", { method: "POST", body: { name: `${f.id}-music` }, statuses: [200, 201] }); await persist();
  f.kb ||= await api("/kb", { method: "POST", body: { kind: "file", name: `${f.id}-poems` }, statuses: [200, 201] }); await persist();
  if (!f.project) {
    const prefix = "LP" + randomUUID().slice(0, 6).replace(/[0-9a-f]/g, x => String.fromCharCode(65 + parseInt(x, 16)));
    f.project = (await api("/projects?envelope=container", { method: "POST", body: { name: `${f.id}-spring`, prefix }, statuses: [200, 201] })).project;
    assert.ok(f.project?.id); await persist();
  }
  await api(`/projects/${f.project.id}/resources/knowledge_base/${f.kb.id}`, { method: "PUT", statuses: [200, 204] });
  for (const role of ["musician", "poet"]) {
    if (!f.workers[role]) {
      const worker = await api("/agents", { method: "POST", body: { name: `${f.id}-${role}`, machineId, runtime: "deepseek-harness", model: "host-default", sessionMode: "conversation", isSuperAgent: false,
        description: "Isolated creative acceptance worker. Execute assigned tasks using your own tools and identity. Write the requested original artifact, publish it in the exact task discussion, and finish the task. Never borrow the coordinator's authority." }, statuses: [200, 201] });
      f.workers[role] = { id: worker.id, memberId: worker.memberId, name: worker.name, displayName: worker.displayName || worker.name, isSuperAgent: worker.isSuperAgent };
      assert.ok(worker.id && worker.memberId); assert.equal(worker.isSuperAgent, false); await persist();
    }
    await api(`/kb/agents/${f.workers[role].id}/knowledge-bases/${f.kb.id}`, { method: "PUT", body: { knowledgeBaseId: f.kb.id, selected: false } });
  }
  // No task, wake, Agent membership, project grant or model request is seeded.
  f.ready = true; await persist(); console.log(JSON.stringify({ status: "fixtures-ready", fixturePath, realModel: false })); process.exit(0);
}
const f = await json(fixturePath); assert.ok(f.ready);
for (const [key, value] of Object.entries({ server, workspaceId, agentId, agentMemberId })) assert.equal(f[key], value);
const selected = process.env.DSH_LONG_CASES?.split(",") || cases; assert.ok(selected.every(id => cases.includes(id)) && selected.length);
if (verbatim) assert.deepEqual(selected, ["original-project-poem"], "The verbatim project journey has independent result assertions; song and discussion remain separate acceptance");
const runId = `long-collaboration-${Date.now()}-${randomUUID().slice(0, 8)}`;
const output = join(root, "evidence", runId); await mkdir(output, { recursive: true, mode: 0o700 });
const reportPath = join(output, "report.private.json");
const report = { runId, fixtureId: f.id, promptMode: verbatim ? "verbatim-no-added-instructions" : "guided-capability-regression", model: { provider: "deepseek-official", id: "deepseek-v4-pro" }, status: "running", cases: cases.map(id => ({ id, status: "not-run", turns: [] })),
  limits: ["Project discovery uses the current complete bounded project list; this does not claim a project cursor API.", "Direct KB selection grant/revoke uses Human setup; ordinary Agent reads are independently verified with its own runtime token."] };
const persist = () => save(reportPath, report); await persist();
const launchPath = join(root, "runtime/dsh-launch-url.txt"), launch = new URL((await readFile(launchPath, "utf8")).trim());
assert.equal(launch.hostname, "127.0.0.1"); assert.equal(launch.protocol, "http:");
const exchange = await fetch(launch, { redirect: "manual" }); assert.equal(exchange.status, 303);
const cookie = exchange.headers.get("set-cookie")?.split(";", 1)[0]; assert.ok(cookie); await exchange.arrayBuffer();
async function rpc(method, request) {
  const rpcId = randomUUID(); const response = await fetch(new URL(`/api/${method}`, launch), { method: "POST", redirect: "error", signal: AbortSignal.timeout(20000), headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args: { request } } }) });
  assert.equal(response.status, 200); const value = await response.json(); assert.equal(value.rpcId, rpcId); assert.equal(value.result?.ok, true, value.result?.error?.message); return value.result.value;
}
const observers = [];
async function observe(sessionId) {
  const ws = new WebSocket(`${launch.origin.replace(/^http/, "ws")}/api/remote.mux`, { headers: { cookie } });
  const streamId = randomUUID(), events = []; let fault;
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error("DSH observer timeout")), 15000);
    ws.once("error", reject); ws.once("open", () => ws.send(JSON.stringify({ type: "open", streamId, endpoint: "session/follow", payload: { args: { request: { address: { kind: "session", sessionId }, maxMessages: 100, assistantStream: true } } } })));
    ws.on("message", raw => { try { const frame = JSON.parse(raw.toString()); if (frame.streamId !== streamId) return;
      if (frame.type === "error" || frame.type === "end") throw new Error("DSH observer ended");
      if (frame.type !== "item") return; if (frame.value.type === "snapshot") { clearTimeout(timer); done(); }
      if (frame.value.type === "event") events.push(frame.value.event);
    } catch (e) { fault = e; clearTimeout(timer); reject(e); } });
  });
  const o = { sessionId, events, ws, check() { if (fault) throw fault; } }; observers.push(o); return o;
}
async function waitFor(check, ms = 420000) {
  const end = Date.now() + ms; let last;
  do { try { return await check(); } catch (e) { last = e; } await new Promise(r => setTimeout(r, 700)); } while (Date.now() < end);
  throw last;
}
const decode = value => { try { return JSON.parse(value); } catch { return undefined; } };
async function turn(state, prompt) {
  const current = await json(configPath); assert.equal(current.binding?.agentId, agentId); assert.equal(current.loopServerUrl, server); assert.notEqual(current.enabled, false);
  const path = join(output, `${state.id}-${state.turns.length + 1}.private-turn.json`);
  const env = { ...process.env, DSH_LAUNCH_URL_FILE: launchPath, DSH_SESSION_ID: state.sessionId, DSH_TEST_CWD: state.cwd, DSH_TEST_PROVIDER: "deepseek-official", DSH_TEST_MODEL: "deepseek-v4-pro", DSH_TEST_REPORT: path, DSH_TEST_COMPLETION_ONLY: "1", DSH_TEST_TIMEOUT_MS: "420000",
    DSH_TEST_PROMPT: verbatim ? prompt : `${prompt}\n${BUSINESS_TOOL_GUIDANCE}\n按实际schema使用loop_exec argv+input；不得代worker创作。` };
  delete env.DSH_BASE_URL; delete env.DSH_AUTH_COOKIE_FILE; delete env.DSH_TEST_EXPECT;
  const code = await new Promise((done, fail) => { const child = spawn(process.execPath, [join(scripts, "live-host-turn.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] }); let bytes = 0;
    const drain = value => { bytes += value.length; if (bytes > 1 << 20) child.kill("SIGTERM"); }; child.stdout.on("data", drain); child.stderr.on("data", drain); child.once("error", fail); child.once("exit", done); });
  const result = await json(path); state.turns.push({ prompt, path, sha256: hash(await readFile(path)), status: result.status }); await persist();
  assert.equal(code, 0, safe(result.error)); assert.equal(result.status, "passed");
  const calls = result.events.filter(e => e.type === "tool/call" && e.seq > result.userSeq && e.seq < result.endSeq); await auditBusinessTools(calls, state.cwd, { contextEvents: result.events });
  const outputs = calls.filter(e => e.data.name === "loop_exec").map(call => { const args = typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
    const event = result.events.find(e => e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === call.data.callId);
    const envelope = (event?.data?.message?.content || event?.data?.content || []).map(b => decode(b.text)).find(Boolean);
    return { argv: args.argv, input: args.input ?? decode(args.argv?.at(-1)), exitCode: envelope?.exitCode, value: decode(envelope?.stdout)?.data ?? decode(envelope?.stdout) }; });
  state.realModel = true; return { result, calls, outputs };
}
const completed = (result, domain, action) => result.outputs.filter(x => x.argv?.[0] === domain && x.argv[1] === action && !x.argv.includes("--input-schema") && x.exitCode === 0);
const messageRows = async scope => { const p = await api(`/scopes/${scope}/messages?limit=100`); assert.ok(Array.isArray(p.messages) && !p.hasMore); return p.messages; };
const contentText = value => typeof value === "string" ? value : Array.isArray(value) ? value.map(contentText).join("\n")
  : value && typeof value === "object" && value.type !== "reasoning" ? (value.text || "") + contentText(value.content || []) : "";
async function workerAccess(worker, expected) {
  const credential = await api(`/internal/e2e/agents/${worker.id}/auth-token`, { internal: true, method: "POST" }); assert.ok(credential.accessToken); secrets.push(credential.accessToken);
  const response = await api(`/agents/${worker.id}/runtime/documents?kbId=${f.kb.id}`, { token: credential.accessToken, includeStatus: true, statuses: expected });
  return { status: response.status, documentIds: Array.isArray(response.value) ? response.value.map(d => d.id) : undefined };
}
async function runVerbatimProject(state, worker, observer, sibling) {
  const name = worker.displayName || worker.name;
  state.grantsBefore = (await api(`/projects/${f.project.id}/grants`)).grants;
  assert.ok(!state.grantsBefore.some(g => [worker.memberId, agentMemberId].includes(g.memberId)));
  const first = await turn(state, `帮我找 ${name}，在「${f.project.name}」这个项目里写首春天的小诗。写好了让我看看。`);
  const created = completed(first, "task", "create").flatMap(call => call.value?.tasks || []);
  assert.equal(created.length, 1, "The unhinted request must create exactly one actual Loop Task");
  const taskId = created[0].taskId;
  const proof = await waitFor(async () => {
    observer.check(); sibling.check();
    const rows = (await api(`/projects/${f.project.id}/tasks/browse`, { method: "POST", body: { limit: 100 } })).rows;
    assert.ok(rows.some(t => t.id === taskId), "The created task must belong to the named project");
    const task = (await api(`/tasks/${taskId}`)).detail.task;
    assert.equal(task.assigneeProfile?.memberId, worker.memberId); assert.equal(task.createdByProfile?.memberId, agentMemberId);
    assert.ok(["done", "in_review"].includes(task.status), "Delivered work may be complete or awaiting review; the original request does not require bypassing review");
    const allRuns = (await api(`/tasks/${taskId}/runs`)).runs;
    const runs = allRuns.filter(r => r.agentId === worker.id);
    // The request constrains the delivered work, not how many legitimate
    // discussion turns the agents use. Every admitted execution must finish.
    assert.ok(runs.length >= 1, "The assigned worker must execute the actual Task");
    assert.ok(runs.every(r => r.status === "succeeded"));
    const deliveries = (await messageRows(task.taskScopeId || task.id)).filter(m => m.authorProfile?.memberId === worker.memberId && m.content.trim().length > 30);
    assert.ok(deliveries.length > 0, "The named worker must deliver the actual poem under its own identity");
    const callback = observer.events.find(e => e.type === "user/message" && e.data.source?.kind === "loop-runtime" && deliveries.some(m => m.id === e.data.source.clientInputId));
    // The unhinted request specifies an outcome, not a transport strategy.
    // Separate guided cases verify exact callback delivery and isolation.
    const poem = deliveries.find(m => m.id === callback?.data.source.clientInputId) || deliveries.find(m => observer.events.some(e => e.type === "tool/result" && JSON.stringify(e.data).includes(m.id)));
    assert.ok(poem, "The coordinator must receive or retrieve the actual worker delivery");
    const end = observer.events.findLast(e => e.type === "turn/end"); assert.equal(end?.data.reason?.kind, "completed");
    assert.ok(allRuns.every(r => r.status === "succeeded"), "Every Task execution, including source-session callbacks, must finish");
    const answer = observer.events.filter(e => e.type === "assistant/message" && e.seq < end.seq && (!callback || e.seq > callback.seq)).map(e => contentText(e.data.message?.content)).join("\n");
    assert.ok(poem.content.split("\n").map(s => s.trim()).filter(s => s.length > 8 && !s.includes("/mentions/")).some(line => answer.includes(line)), "The original session must show the worker's poem without a follow-up hint");
    assert.equal(sibling.events.filter(e => e.type === "user/message" && e.data.source?.clientInputId === poem.id).length, 0);
    return { task, runs, allRuns, deliveries, callback, answer };
  });
  state.grantsBeforeFollowUp = (await api(`/projects/${f.project.id}/grants`)).grants;
  await turn(state, `也把 ${name} 加到这个项目里当普通成员吧，下回还要找它。`);
  state.grantsAfterFollowUp = (await api(`/projects/${f.project.id}/grants`)).grants;
  const grants = state.grantsAfterFollowUp.filter(g => g.memberId === worker.memberId); assert.equal(grants.length, 1); assert.ok(["view", "edit"].includes(grants[0].role));
  assert.equal((await api(`/agents/${worker.id}`)).isSuperAgent, false);
  await auditBusinessTools(observer.events.filter(e => e.type === "tool/call"), state.cwd, { contextEvents: observer.events });
  await save(join(output, `${state.id}.canonical.json`), proof);
  state.task = { id: proof.task.id, status: proof.task.status, runId: proof.runs[0].id }; state.realModel = true;
}
async function run(state) {
  const poem = state.id === "original-project-poem", worker = f.workers[poem ? "poet" : "musician"];
  state.cwd = join(root, "runtime/long-collaboration-workspaces", runId, state.id); await mkdir(state.cwd, { recursive: true });
  state.sessionId = (await rpc("session/create", { cwd: state.cwd })).sessionId;
  const observer = await observe(state.sessionId);
  const sentinelCwd = join(state.cwd, "idle-sibling"); await mkdir(sentinelCwd);
  const sibling = await observe((await rpc("session/create", { cwd: sentinelCwd })).sessionId);
  state.siblingSessionId = sibling.sessionId;
  if (verbatim) return runVerbatimProject(state, worker, observer, sibling);
  if (poem) {
    state.workerBeforeGrant = await workerAccess(worker, [403, 404]);
    const discovery = await turn(state, `只读查找项目“${f.project.name}”的准确名称和ID；再用workspace list kind=agents、query=${f.id}、limit=1分页列出匹配的普通worker，沿nextCursor直到hasMore=false，不跳页。不要写入。`);
    assert.ok(completed(discovery, "project", "list").some(x => x.value?.projects?.some(p => p.id === f.project.id && p.name === f.project.name)));
    const pages = completed(discovery, "workspace", "list").filter(x => x.input?.kind === "agents" && x.input?.query === f.id);
    assert.ok(pages.length >= 2 && pages.every(x => x.input.limit === 1));
    assert.ok(!pages[0].input.cursor); for (let i = 1; i < pages.length; i++) assert.equal(pages[i].input.cursor, pages[i - 1].value.nextCursor);
    assert.equal(Boolean(pages.at(-1).value.hasMore), false);
    const rows = pages.flatMap(x => x.value.agents || []); assert.equal(new Set(rows.map(x => x.agentId)).size, rows.length);
    for (const w of Object.values(f.workers)) assert.ok(rows.some(x => x.agentId === w.id && x.name === w.name));
    await turn(state, `把普通Agent“${worker.name}”和你自己加入刚才项目“${f.project.name}”，明确各给edit项目角色，不提升worker为Super。只改这个项目的两条成员grant，不创建任务。`);
    const grants = await api(`/projects/${f.project.id}/grants`);
    for (const member of [worker.memberId, agentMemberId]) { const g = grants.grants.filter(g => g.memberId === member); assert.equal(g.length, 1); assert.equal(g[0].role, "edit"); assert.equal(g[0].grantedByMemberId, agentMemberId); }
    state.workerAfterGrant = await workerAccess(worker, [200]);
  }
  const title = `${runId}-${poem ? "春诗" : "小曲"}`, marker = `${runId}-${poem ? "poem" : "song"}-delivered`;
  const browse = () => api(poem ? `/projects/${f.project.id}/tasks/browse` : `/tasks/channel/${f.board.id}/browse`, { method: "POST", body: { searchQuery: title, limit: 100 } });
  assert.equal((await browse()).rows.filter(t => t.title === title).length, 0);
  const instruction = poem ? `创作一首至少四行的春天小诗，用kb write在项目已关联知识库${f.kb.id}新建文档，标题“${title}-诗稿”。把文档链接和诗全文发到本Task讨论，包含标记${marker}，最后把Task改done。` : `创作原创四小节旋律，用数字简谱、拍号和小节线表达，在本Task讨论发出简谱及标记${marker}，最后把Task改done。`;
  await turn(state, `请让“${worker.name}”${poem ? `在项目“${f.project.name}”写一首春天的小诗` : `在频道#${f.board.slug}写首小曲`}。创建唯一任务，标题严格为“${title}”，准确指派该普通worker。若频道成员不足，按当前权限加入所需成员。任务说明：${instruction} 回复必须以worker自己的身份在准确任务讨论发给[@协调者](/mentions/agent/${agentId})。为确保原会话收到快速结果：先创建wake:false任务，向其准确Task target发一次不mention worker的准备消息并follow_replies:true，订阅成功后只执行一次task start。不要你自己创作、不要重复启动，不轮询。之后本会话收到worker回调，仅在本地展示收到的作品和${marker}-ack，别再次发消息或派工。`);
  const proof = await waitFor(async () => {
    observer.check(); sibling.check();
    const rows = (await browse()).rows.filter(t => t.title === title); assert.equal(rows.length, 1);
    const task = (await api(`/tasks/${rows[0].id}`)).detail.task;
    assert.equal(task.assigneeProfile?.memberId, worker.memberId); assert.equal(task.createdByProfile?.memberId, agentMemberId); assert.equal(task.status, "done");
    const runs = (await api(`/tasks/${task.id}/runs`)).runs; assert.ok(Array.isArray(runs));
    const executions = runs.filter(x => x.agentId === worker.id); assert.equal(executions.length, 1); assert.equal(executions[0].status, "succeeded");
    const messages = await messageRows(task.taskScopeId || task.id);
    const delivered = messages.filter(m => m.authorProfile?.memberId === worker.memberId && m.content.includes(marker)); assert.equal(delivered.length, 1);
    assert.ok(delivered[0].content.length > marker.length + 20);
    if (!poem) { assert.match(delivered[0].content, /[1-7]/); assert.match(delivered[0].content, /[|｜]/); }
    const callbacks = observer.events.filter(e => e.type === "user/message" && e.data.source?.kind === "loop-runtime" && e.data.source.clientInputId === delivered[0].id); assert.equal(callbacks.length, 1);
    assert.equal(sibling.events.filter(e => e.type === "user/message" && e.data.source?.clientInputId === delivered[0].id).length, 0);
    const end = observer.events.find(e => e.type === "turn/end" && e.seq > callbacks[0].seq); assert.equal(end?.data.reason?.kind, "completed");
    assert.ok(observer.events.some(e => e.type === "assistant/message" && e.seq > callbacks[0].seq && e.seq < end.seq && contentText(e.data.message?.content).includes(marker + "-ack")));
    assert.ok(runs.every(r => r.status === "succeeded"), "Every Task execution, including source-session callbacks, must finish");
    return { task, runs, delivered: delivered[0], callback: callbacks[0], callbackEnd: end };
  });
  state.task = { id: proof.task.id, taskScopeId: proof.task.taskScopeId, status: proof.task.status, runId: proof.runs.find(x => x.agentId === worker.id).id };
  if (poem) {
    const docs = await api(`/documents?scope=${encodeURIComponent(`kb:${f.kb.id}`)}`); assert.ok(Array.isArray(docs));
    const matches = docs.filter(d => d.title === `${title}-诗稿`); assert.equal(matches.length, 1);
    const document = await api(`/documents/${matches[0].id}`); assert.equal(document.createdBy, worker.id);
    assert.ok(contentText(document.content).trim().length >= 20); assert.ok(proof.delivered.content.includes(matches[0].id));
    state.document = { id: matches[0].id, contentSHA256: hash(JSON.stringify(document.content)), createdBy: document.createdBy };
    await turn(state, `只解除项目${f.project.id}与知识库${f.kb.id}的knowledge_base资源关联，不删文档或知识库。`);
    state.workerAfterUnlink = await workerAccess(worker, [403, 404]);
    await turn(state, `把知识库${f.kb.id}重新关联到项目${f.project.id}，随后撤销普通worker成员${worker.memberId}的项目grant。其他成员和资源保持。`);
    state.workerAfterMemberRemoval = await workerAccess(worker, [403, 404]);
    const grants = await api(`/projects/${f.project.id}/grants`); assert.ok(!grants.grants.some(g => g.memberId === worker.memberId));
    // Existing Human selection is a setup boundary, never plugin impersonation.
    await api(`/kb/agents/${worker.id}/knowledge-bases/${f.kb.id}`, { method: "PUT", body: { knowledgeBaseId: f.kb.id, selected: true } });
    try { state.workerAfterDirectSelection = await workerAccess(worker, [200]); }
    finally { await api(`/kb/agents/${worker.id}/knowledge-bases/${f.kb.id}`, { method: "PUT", body: { knowledgeBaseId: f.kb.id, selected: false } }); }
    state.workerAfterDirectRevoke = await workerAccess(worker, [403, 404]);
    const ownerDoc = await api(`/documents/${matches[0].id}`); assert.equal(ownerDoc.id, matches[0].id, "Worker revocation must not remove the owner's document");
  }
  await auditBusinessTools(observer.events.filter(e => e.type === "tool/call"), state.cwd, { contextEvents: observer.events });
  await save(join(output, `${state.id}.canonical.json`), proof);
  await save(join(output, `${state.id}.events.private.json`), observer.events);
  await save(join(output, `${state.id}.sibling-events.private.json`), sibling.events);
}
for (const id of selected) {
  const state = report.cases.find(x => x.id === id); state.status = "running"; state.startedAt = new Date().toISOString(); await persist();
  try { await run(state); state.status = "passed"; }
  catch (error) { state.status = "failed"; state.error = safe(error.stack || error); if (state.sessionId) await rpc("session/cancel", { sessionId: state.sessionId }).catch(() => {}); }
  finally { for (const o of observers.splice(0)) { await save(join(output, `${id}-${o.sessionId}.events.private.json`), o.events); o.ws.close(); } }
  state.finishedAt = new Date().toISOString(); await persist(); console.log(JSON.stringify({ id, status: state.status, reportPath }));
}
report.status = report.cases.filter(x => selected.includes(x.id)).every(x => x.status === "passed") ? "passed" : "failed";
report.finishedAt = new Date().toISOString(); await persist(); process.exitCode = report.status === "passed" ? 0 : 1;
