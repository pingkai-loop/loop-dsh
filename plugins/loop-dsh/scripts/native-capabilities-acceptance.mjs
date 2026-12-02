#!/usr/bin/env node
/** Fresh real-DSH acceptance; Human requests only seed/read canonical evidence.
 * DSH_CAPABILITIES_ROOT=<isolated final root> [DSH_CAPABILITIES_CASES=knowledge,knowledge-cancel,knowledge-documents,knowledge-documents-large,drive,extension]
 * node native-capabilities-acceptance.mjs --prepare | --run | --list
 * --run requires DSH_CAPABILITIES_PROVIDER_LOG for the real Knowledge Worker case.
 * No runtime credentials enter prompts, stdout, or the model's working directory.
 */
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditBusinessTools, BUSINESS_TOOL_GUIDANCE } from "./business-tool-audit.mjs";

const cases = ["knowledge", "knowledge-cancel", "knowledge-documents", "knowledge-documents-large", "drive", "extension"];
if (process.argv.includes("--list")) {
  console.log(JSON.stringify({ cases, executable: true, status: "not-run", verification: "real DSH model + native tools + canonical effects" }));
  process.exit(0);
}
assert.ok(process.argv.includes("--prepare") || process.argv.includes("--run") || process.argv.includes("--verify-recorded-knowledge"), "Use --prepare, --run, --verify-recorded-knowledge or --list");
assert.ok(process.env.DSH_CAPABILITIES_ROOT, "An explicit isolated acceptance root is required");
const root = await realpath(resolve(process.env.DSH_CAPABILITIES_ROOT));
const scripts = dirname(fileURLToPath(import.meta.url));
const configPath = join(root, "runtime/dsh-home/loop-dsh/config-v3.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
const account = JSON.parse(await readFile(join(root, "runtime/test-account.json"), "utf8"));
const server = `http://127.0.0.1:${process.env.DSH_CAPABILITIES_LOOP_PORT || "33429"}`;
assert.equal(config.loopServerUrl, server, "Only the explicitly isolated numeric loopback service is allowed");
assert.equal(resolve(config.loopConfigDir), join(root, "runtime/loop-home"));
assert.ok(config.enabled !== false && config.binding?.isSuperAgent);
const { workspaceId, agentId, memberId: agentMemberId } = config.binding;
const owner = account.workspaces.find(w => w.id === workspaceId);
assert.ok(owner?.memberId && account.session?.accessToken);
const secrets = [account.password, account.session.accessToken, account.session.refreshToken, config.oauth?.refreshToken].filter(Boolean);
const safe = value => secrets.reduce((s, secret) => s.split(secret).join("[redacted]"), String(value));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const writePrivate = async (path, value) => { await writeFile(path, safe(JSON.stringify(value, null, 2)) + "\n", { mode: 0o600 }); await chmod(path, 0o600); };
const base = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;
async function http(path, { method = "GET", body, statuses = [200], internal = false, bytes = false } = {}) {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  if (internal) assert.ok(path.startsWith(`/internal/e2e/agents/${agentId}/`));
  const response = await fetch(server + (internal ? "" : base) + path, {
    method, redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json", ...(internal ? {} : { Authorization: `Bearer ${account.session.accessToken}`, "X-Workspace-Id": workspaceId }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!statuses.includes(response.status)) throw new Error(`${method} ${path}: HTTP ${response.status}: ${safe((await response.text()).slice(0, 1200))}`);
  if (bytes) return Buffer.from(await response.arrayBuffer());
  return response.status === 204 ? null : response.json();
}
const fixturePath = join(root, "runtime/native-capabilities-fixtures.json");
if (process.argv.includes("--prepare")) {
  let existing;
  try { existing = JSON.parse(await readFile(fixturePath, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (existing) {
    assert.ok(process.argv.includes("--resume-prepare") && !existing.ready, "Fixtures already exist; use --run or --prepare --resume-prepare for incomplete setup");
    for (const [key, value] of Object.entries({ server, workspaceId, agentId, agentMemberId })) assert.equal(existing[key], value);
  }
  const id = existing?.id || `cap-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const f = existing || { schemaVersion: 1, id, server, workspaceId, agentId, agentMemberId, ownerMemberId: owner.memberId, ready: false,
    secret: `NATIVE-QA-${randomBytes(12).toString("hex")}`, filename: `${id}.txt`, verificationLevel: "fixture-setup-only", realModel: false };
  await writePrivate(fixturePath, f);
  f.knowledge = f.knowledge || await http(`/internal/e2e/agents/${agentId}/knowledge-base`, { internal: true, method: "POST", body: {
    filename: f.filename, content: `验收记录 ${id}\n唯一校验口令：${f.secret}\n此口令仅用于隔离测试，回答时准确引用本文件。\n`,
  } });
  await writePrivate(fixturePath, f);
  f.drive = f.drive || await http(`/internal/e2e/agents/${agentId}/drive`, { internal: true, method: "POST" });
  await writePrivate(fixturePath, f);
  f.extension = f.extension || await http(`/internal/e2e/agents/${agentId}/app-extension`, { internal: true, method: "POST" });
  assert.ok(f.knowledge.id && f.knowledge.sourceId && f.drive.accessibleDriveId && f.extension.installationId);
  f.ready = true;
  await writePrivate(fixturePath, f);
  console.log(JSON.stringify({ status: "fixtures-ready", fixturePath, fixtureId: id, realModel: false }));
  process.exit(0);
}
const f = JSON.parse(await readFile(fixturePath, "utf8"));
for (const [key, value] of Object.entries({ server, workspaceId, agentId, agentMemberId })) assert.equal(f[key], value);
assert.ok(f.ready);
const selected = process.env.DSH_CAPABILITIES_CASES?.split(",") || cases;
assert.ok(selected.length && selected.every(c => cases.includes(c)));
let resumeKnowledge;
if (process.env.DSH_CAPABILITIES_RESUME_KNOWLEDGE_REPORT) {
  assert.deepEqual(selected, ["knowledge"], "Resume only the previous Knowledge case");
  const path = await realpath(resolve(process.env.DSH_CAPABILITIES_RESUME_KNOWLEDGE_REPORT));
  const rel = relative(join(root, "evidence"), path);
  assert.ok(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../"));
  const previous = JSON.parse(await readFile(path, "utf8"));
  for (const [key, value] of Object.entries({ server, workspaceId, agentId })) assert.equal(previous[key], value);
  assert.equal(previous.fixtureId, f.id);
  const state = previous.cases.find(c => c.id === "knowledge");
  assert.ok(state?.sessionId && state.turns?.length && state.status === "failed");
  const requestId = state.resumedRequestId || `${previous.runId}-ask`;
  let priorPending = false, accepted;
  for (const receipt of state.turns) {
    const turn = JSON.parse(await readFile(receipt.path, "utf8"));
    assert.equal(turn.sessionId, state.sessionId);
    for (const event of turn.events || []) if (event.type === "tool/result") {
      for (const block of event.data?.message?.content || event.data?.content || []) {
        let envelope, value;
        try { envelope = JSON.parse(block.text); value = JSON.parse(envelope.stdout)?.data; }
        catch { continue; } // Schema/non-JSON results are not pending receipts.
        if (envelope.exitCode === 0 && value?.clientRequestId === requestId && value.status === "pending") {
          priorPending = true;
          const ids = { sessionId: value.sessionId, turnId: value.turnId, attemptId: value.attemptId };
          assert.ok(ids.sessionId && ids.turnId && ids.attemptId);
          if (accepted) assert.deepEqual(ids, accepted, "Original polls must refer to one accepted request");
          accepted = ids;
        }
      }
    }
  }
  assert.ok(priorPending, "The original model must have recorded this accepted pending receipt");
  resumeKnowledge = { path, reportSHA256: hash(await readFile(path)), sessionId: state.sessionId, cwd: await realpath(state.cwd), requestId, priorPending, accepted };
}
const runId = `native-capabilities-${Date.now()}-${randomUUID().slice(0, 8)}`;
const output = join(root, "evidence", runId);
await mkdir(output, { recursive: true, mode: 0o700 });
const reportPath = join(output, "report.json");
const report = { runId, fixtureId: f.id, server, workspaceId, agentId, startedAt: new Date().toISOString(), runner: { path: fileURLToPath(import.meta.url), sha256: hash(await readFile(fileURLToPath(import.meta.url))) }, verificationLevel: "real-model-native-capabilities", model: {provider: "deepseek-official", id: "deepseek-v4-pro"},
  cases: cases.map(id => ({ id, status: "not-run", realModel: false })), limitations: ["Knowledge provider transport is E2E opt-in; production MaaS billing is not tested."] };
const save = () => writePrivate(reportPath, report);
await save();
const parse = value => { try { return JSON.parse(value); } catch { return undefined; } };
const argsOf = call => typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
const inside = (basePath, path) => { const r = relative(basePath, path); return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith("../")); };
async function fileInside(cwd, value) {
  const path = resolve(cwd, value);
  assert.ok(inside(cwd, path), "Drive accessed a path outside its case cwd");
  let ancestor = path;
  for (;;) { try { assert.ok(inside(cwd, await realpath(ancestor)), "Drive followed a symlink outside its case cwd"); return; }
    catch (e) { if (e.code !== "ENOENT") throw e; ancestor = dirname(ancestor); } }
}
async function modelTurn(state, prompt, { localWrites = true } = {}) {
  const current = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(current.binding?.agentId, agentId); assert.equal(current.loopServerUrl, server); assert.notEqual(current.enabled, false);
  const launchPath = join(root, "runtime/dsh-launch-url.txt");
  const launch = new URL((await readFile(launchPath, "utf8")).trim());
  assert.equal(launch.hostname, "127.0.0.1"); assert.equal(launch.protocol, "http:");
  const n = state.turns.length + 1;
  const turnPath = join(output, `${state.id}-${n}.private-turn.json`);
  const env = { ...process.env, DSH_LAUNCH_URL_FILE: launchPath, DSH_TEST_CWD: state.cwd,
    DSH_TEST_PROMPT: `${prompt}\n${BUSINESS_TOOL_GUIDANCE}\n使用 loop_exec 的 argv+input 对象。`,
    DSH_TEST_PROVIDER: "deepseek-official", DSH_TEST_MODEL: "deepseek-v4-pro",
    DSH_TEST_COMPLETION_ONLY: "1", DSH_TEST_REPORT: turnPath, DSH_TEST_TIMEOUT_MS: process.env.DSH_TEST_TIMEOUT_MS || "360000" };
  delete env.DSH_BASE_URL; delete env.DSH_AUTH_COOKIE_FILE; delete env.DSH_TEST_EXPECT; delete env.DSH_SESSION_ID;
  if (state.sessionId) env.DSH_SESSION_ID = state.sessionId;
  const exit = await new Promise((ok, fail) => {
    const child = spawn(process.execPath, [join(scripts, "live-host-turn.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let size = 0; const consume = chunk => { size += chunk.length; if (size > 1 << 20) child.kill("SIGTERM"); };
    child.stdout.on("data", consume); child.stderr.on("data", consume); child.once("error", fail); child.once("exit", (code, signal) => ok({ code, signal }));
  });
  const turn = JSON.parse(await readFile(turnPath, "utf8"));
  state.turns.push({ path: turnPath, sha256: hash(await readFile(turnPath)), sessionId: turn.sessionId, requestId: turn.requestId, status: turn.status });
  state.sessionId = turn.sessionId;
  if (turn.events?.some(e => e.type === "assistant/message" || e.type === "session-log-deepseek/delivery-accepted")) state.realModel = true;
  await save();
  assert.equal(exit.code, 0, safe(turn.error || `driver ${exit.code}/${exit.signal}`));
  assert.equal(turn.status, "passed");
  assert.ok(Number.isInteger(turn.userSeq) && Number.isInteger(turn.endSeq));
  const calls = turn.events.filter(e => e.seq > turn.userSeq && e.seq < turn.endSeq && e.type === "tool/call");
  await auditBusinessTools(calls, state.cwd, { contextEvents: turn.events, localWrites });
  const outputs = [];
  for (const call of calls) {
    if (call.data.name !== "loop_exec") continue;
    const args = argsOf(call), input = args.input ?? parse(args.argv?.at(-1));
    if (args.argv?.[0] === "drive") for (const key of ["src", "dst", "srcDir", "dstDir"]) {
      const path = input?.[key]; if (path && !path.startsWith("drive://")) await fileInside(state.cwd, path);
    }
    const result = turn.events.find(e => e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === call.data.callId);
    const blocks = result?.data?.message?.content ?? result?.data?.content ?? [];
    const envelope = blocks.map(b => b.text && parse(b.text)).find(Boolean);
    outputs.push({ argv: args.argv, input, exitCode: envelope?.exitCode, value: parse(envelope?.stdout)?.data ?? parse(envelope?.stdout), callId: call.data.callId });
  }
  assert.ok(outputs.length, "No actual loop_exec call recorded");
  state.realModel = true;
  return { turn, calls, outputs };
}
const successful = (run, domain, action) => run.outputs.filter(x => x.argv?.[0] === domain && x.argv?.[1] === action && !x.argv.includes("--input-schema") && x.exitCode === 0);

async function knowledgeDocumentsLarge(state) {
  const title = `${runId} lossless structured document`;
  const content = {type:'doc',content:Array.from({length:1200},(_,i)=>({type:'paragraph',content:[{type:'text',text:`${i}: ordinary remote knowledge document 中文、引号“\\”\"与换行\n、表情🌱。${'原始结构完整保留。'.repeat(4)}`}]}))};
  const source = join(state.cwd,'source.json'), exported = join(state.cwd,'readback.json');
  const bytes = Buffer.from(JSON.stringify(content)); assert.ok(bytes.length>65536);
  await writeFile(source,bytes,{mode:0o600});
  const run = await modelTurn(state,`工作目录已准备好 source.json，它是完整的 TipTap 云文档 JSON。请将这份文件原样创建为知识库 ${f.knowledge.id} 中标题“${title}”的云文档，再从 Loop 读回完整结构并保存到 readback.json。源文件已由测试程序校验为有效结构。直接将文件交给 Loop，不需要读取、统计或对比本地文件；验收程序会独立核对完整内容。完成后报出文档 ID 即可。不要用本地复制或重写代替从 Loop 导出；不要修改其他资源。`, { localWrites: false });
  const creates=successful(run,'kb','write').filter(x=>x.value?.created===true);assert.equal(creates.length,1);
  assert.equal(resolve(state.cwd,creates[0].input?.contentJSONFile||''),source);
  const id=creates[0].value.documentId;assert.ok(id);
  const reads=successful(run,'kb','read').filter(x=>x.value?.ref===id&&x.input?.format==='json');
  assert.ok(reads.some(x=>resolve(state.cwd,x.input?.contentJSONFile||'')===exported));
  const canonical=await http(`/documents/${id}`);assert.equal(canonical.title,title);assert.equal(canonical.knowledgeBaseId,f.knowledge.id);assert.equal(canonical.createdBy,agentId);assert.deepEqual(canonical.content,content);
  const outputBytes=await readFile(exported);assert.deepEqual(JSON.parse(outputBytes),content);assert.deepEqual(await readFile(source),bytes);
  return {documentId:id,knowledgeBaseId:f.knowledge.id,creatorAgentId:canonical.createdBy,sourceBytes:bytes.length,exportedBytes:outputBytes.length,sourceSHA256:hash(bytes),exportedSHA256:hash(outputBytes),canonicalJSONSHA256:hash(Buffer.from(JSON.stringify(canonical.content))),completeJSONEqual:true,hostWritesAllowed:false};
}

async function knowledgeDocuments(state) {
  const title = `${runId} document lifecycle`, original = `${runId}-original`, appended = `${runId}-updated`;
  const text = node => !node ? "" : Array.isArray(node) ? node.map(text).join("\n")
    : typeof node === "string" ? node : [node.text || "", text(node.content)].filter(Boolean).join("\n");
  const created = await modelTurn(state,
    `在知识库 ${f.knowledge.id} 新建一份标题为“${title}”的云文档，正文只有一段“${original}”。创建后读回正文，并在该知识库的文档列表中确认它存在。不要修改其他资源。`);
  const creates = successful(created, "kb", "write").filter(x => x.value?.created === true);
  assert.equal(creates.length, 1);
  const id = creates[0].value?.documentId; assert.ok(id);
  assert.ok(successful(created, "kb", "read").some(x => x.value?.ref === id));
  assert.ok(successful(created, "kb", "tree").some(x => x.value?.nodes?.some(n => n.ref === id)));
  const first = await http(`/documents/${id}`);
  assert.equal(first.title, title); assert.equal(first.knowledgeBaseId, f.knowledge.id);
  assert.equal(first.createdBy, agentId, "The creator must be the actual Agent, not its owner");
  assert.equal(text(first.content), original);
  state.documentId = id; await save();
  const updated = await modelTurn(state,
    `读取刚创建的云文档 ${id}，保留原文，追加独立一段“${appended}”。只更新同一份文档，然后读回确认。`);
  const updates = successful(updated, "kb", "write").filter(x => x.value?.documentId === id && x.value?.created !== true);
  assert.equal(updates.length, 1);
  assert.ok(successful(updated, "kb", "read").some(x => x.value?.ref === id));
  const second = await http(`/documents/${id}`);
  assert.equal(second.id, id); assert.equal(second.title, title); assert.equal(second.createdBy, agentId);
  assert.equal(text(second.content), `${original}\n${appended}`);
  assert.deepEqual(second.content.content.slice(0, first.content.content.length), first.content.content);
  const audit = await http(`/kb/${f.knowledge.id}/audit-events?page=1&per_page=100`);
  const writes = audit.filter(e => e.resourceId === id && e.action === "document.update");
  assert.ok(writes.length > 0); assert.ok(writes.every(e => e.actorId === agentId));
  const removed = await modelTurn(state, `归档本次测试云文档 ${id}，然后通过知识库文档列表确认它已不在活动文档中。不要删除或修改其他内容。`);
  assert.equal(successful(removed, "kb", "rm").filter(x => x.input?.documentId === id || x.input?.ref === id).length, 1);
  const lists = successful(removed, "kb", "tree"); assert.ok(lists.length);
  assert.ok(lists.some(x => x.value?.hasMore === false && !x.value?.nodes?.some(n => n.ref === id)));
  await http(`/documents/${id}`, { statuses: [404], bytes: true });
  return { documentId: id, knowledgeBaseId: f.knowledge.id, creatorAgentId: first.createdBy,
    updateAuditIds: writes.map(e => e.id), bodySHA256: hash(Buffer.from(text(second.content))), archived: true };
}

async function knowledge(state) {
  assert.ok(process.env.DSH_CAPABILITIES_PROVIDER_LOG, "Set DSH_CAPABILITIES_PROVIDER_LOG to the final real-QA server log");
  const providerLog = await realpath(resolve(process.env.DSH_CAPABILITIES_PROVIDER_LOG));
  assert.ok(inside(join(root, "logs"), providerLog), "Explicit final-server log under this root is required for real provider proof");
  const initialLogLength = resumeKnowledge ? 0 : (await readFile(providerLog)).length;
  const requestId = resumeKnowledge?.requestId || `${runId}-ask`;
  const question = `验收记录 ${f.id} 的唯一校验口令是什么？只依据知识文件 ${f.filename} 回答并给出引用。`;
  let listedSource;
  let completed, accepted = resumeKnowledge?.accepted, initialPending = resumeKnowledge?.priorPending || false;
  for (let attempt = 0; attempt < 8; attempt++) {
    const listVersion = !resumeKnowledge && attempt === 0;
    const metadata = listVersion ? `在同一轮中先用 kb tree 查询这个 source 中 ${f.filename} 的文件元数据并记录 version，再发起问答；不要读取文件正文。` : "";
    const run = await modelTurn(state, `${attempt ? "继续轮询此前知识问答，保持完全相同的 question 和 clientRequestId；先重新获取本轮sourceRef。" : "请调用托管知识问答 Worker。"}先用 kb list（kbIds=[${JSON.stringify(f.knowledge.id)}]）取对应 sourceRef。${metadata}然后 kb ask，mode=qa，clientRequestId=${requestId}，question=${JSON.stringify(question)}，sourceRefs只含该source。不得用 kb read/search 或本地读文件自行代答。若 pending，本轮只报告 pending；若 completed，返回答案和引用。`, { localWrites: false });
    assert.ok(!run.outputs.some(o => o.argv?.[0] === "kb" && ["read", "search", "download"].includes(o.argv[1])), "Must exercise Knowledge Worker, not direct source answer");
    const asks = successful(run, "kb", "ask").filter(o => o.input?.clientRequestId === requestId);
    assert.ok(asks.length, "Required successful kb ask with stable request ID");
    if (listVersion) {
      const firstAsk = run.calls.find(c => c.data.callId === asks[0].callId);
      const lists = successful(run, "kb", "tree").filter(o => run.turn.events.some(e => e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === o.callId && e.seq < firstAsk.seq));
      const matches = lists.flatMap(o => o.value?.nodes || []).filter(n => n.kind === "file" && n.name === f.filename);
      assert.ok(matches.length && matches.every(n => n.version === matches[0].version), "Actual file listing must complete before the initial QA call");
      assert.match(matches[0].version, /^kbv_[A-Za-z0-9]+$/);
      listedSource = { fileId: f.knowledge.fileId, filename: f.filename, version: matches[0].version, receipt: state.turns.at(-1) };
      state.listedSource = listedSource;
      await save();
    }
    for (const ask of asks) {
      assert.equal(ask.input.question, question);
      const identity = { sessionId: ask.value?.sessionId, turnId: ask.value?.turnId, attemptId: ask.value?.attemptId };
      assert.ok(identity.sessionId && identity.turnId && identity.attemptId);
      if (accepted) assert.deepEqual(identity, accepted, "Polling after local idle/readmission must reuse the original accepted QA attempt");
      else { accepted = identity; state.accepted = accepted; await save(); }
      if (ask.value?.status === "pending") initialPending = true;
      if (ask.value?.status === "completed") completed = ask.value;
      assert.ok(!["failed", "stopped", "cancelled"].includes(ask.value?.status), `Knowledge ask ${ask.value?.status}/${ask.value?.errorCode}`);
    }
    if (completed) break;
    await new Promise(r => setTimeout(r, 5000));
  }
  assert.ok(completed?.sessionId && completed?.turnId && completed?.attemptId, "Worker did not complete within bounded real-model polling");
  if (resumeKnowledge) assert.deepEqual({ sessionId: completed.sessionId, turnId: completed.turnId, attemptId: completed.attemptId }, resumeKnowledge.accepted, "Recovery must return the original accepted attempt, not silently create a new job");
  assert.ok(initialPending, "Pending receipt/poll path was not observed");
  assert.ok(completed.answer.includes(f.secret), "Worker answer did not retrieve the hidden random fact");
  assert.ok(completed.citations?.length > 0);
  return verifyKnowledge(completed, initialPending, providerLog, initialLogLength, listedSource);
}

async function knowledgeCancellation(state) {
  const requestId = `${runId}-cancel`;
  const question = `请依据文件 ${f.filename} 分析验收记录 ${f.id}，逐项说明其中事实、来源、可验证边界和未知事项，给出详细分析及引用。`;
  const args = `mode=qa，clientRequestId=${requestId}，question=${JSON.stringify(question)}`;
  const source = `先用 kb list（kbIds=[${JSON.stringify(f.knowledge.id)}]）取本轮 sourceRef，sourceRefs 只包含这个 source`;
  const {quote, sql} = await knowledgeEvidenceReader();
  const read = async () => (await sql(`SELECT JSON_OBJECT('turnId',id,'sessionId',session_id,'attemptId',current_attempt_id,'status',status,'started',started_at IS NOT NULL) FROM knowledge_qa_turns WHERE workspace_id=${quote(workspaceId)} AND idempotency_key=${quote(requestId)}`))[0];
  let running, observing = true;
  const observed = [];
  const monitor = (async () => {
    while (observing) {
      const row = await read();
      if (row && observed.at(-1)?.status !== row.status) observed.push({...row, observedAt: new Date().toISOString()});
      if (row?.status === "generating") running = row;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  })();
  let started;
  try {
    started = await modelTurn(state, `请先启动一次托管知识问答，再立即取消它。${source}；先用 kb ask，${args}。收到 pending 后，在本轮立即用完全相同的参数加 cancel=true 取消；不等答案、不自行代答、不创建第二次请求。`);
  } finally { observing = false; await monitor; }
  const asks = successful(started, "kb", "ask").filter(x => x.input?.clientRequestId === requestId);
  const pending = asks.find(x => !x.input?.cancel)?.value;
  const receipt = asks.find(x => x.input?.cancel === true)?.value;
  await writePrivate(join(output, "knowledge-cancel.observed.json"), {pending, receipt, observed});
  assert.equal(pending?.status, "pending", "Cancellation must start from an actual pending Worker request");
  for (const key of ["sessionId", "turnId", "attemptId"]) assert.ok(typeof pending[key] === "string" && pending[key].length > 0);
  assert.ok(running?.started, "Actual Knowledge Worker must enter generation; a queue-only cancel does not cover this case");
  assert.equal(receipt?.status, "canceled");
  assert.equal(receipt.turnId, pending.turnId); assert.equal(receipt.attemptId, pending.attemptId);
  const cancelPrompt = `再次取消刚才的知识问答，核对结果。${source}，使用 kb ask，${args}，cancel=true。保持原 requestId 和问题，不创建新的问答。`;
  // Repeat via the real Agent API; a late Worker result must not resurrect the turn.
  const repeated = await modelTurn(state, cancelPrompt);
  const replay = successful(repeated, "kb", "ask").find(x => x.input?.clientRequestId === requestId && x.input?.cancel === true)?.value;
  assert.equal(replay?.status, "canceled"); assert.equal(replay.attemptId, pending.attemptId);
  assert.equal(replay.turnId, pending.turnId); assert.ok(!replay.answer); assert.equal(replay.citations?.length || 0, 0);
  const after = await read(); assert.equal(after.status, "canceled"); assert.equal(after.attemptId, pending.attemptId);
  await http(`/knowledge-qa/sessions/${pending.sessionId}/turns/${pending.turnId}/replay`, {statuses: [404]});
  const proof = {pending, running, observed, receipt, replay, after, verification: "real DSH/DeepSeek + actual Knowledge Worker generation + native cancel/replay + canonical isolated SQL readback"};
  await writePrivate(join(output, "knowledge-cancel.canonical.json"), proof);
  return {sessionId: pending.sessionId, turnId: pending.turnId, attemptId: pending.attemptId, observedGenerating: true, status: after.status, repeatedCancelIdempotent: true};
}

async function knowledgeEvidenceReader() {
  const receipt = JSON.parse(await readFile(join(root, "evidence/server-process.json"), "utf8"));
  const {coreSchema, resourceSchema} = receipt;
  assert.match(coreSchema, /^loop_[a-z0-9_]+$/); assert.match(resourceSchema, /^loop_[a-z0-9_]+$/);
  const quote = value => { assert.match(value, /^[A-Za-z0-9_-]{1,160}$/); return `'${value}'`; };
  const sql = async query => {
    assert.ok(query.startsWith("SELECT "));
    const {stdout} = await promisify(execFile)("mysql", ["--protocol=TCP", "-h", "127.0.0.1", "-P", "14329", "-u", "root", "--batch", "--raw", "-N", coreSchema, "-e", query], {timeout: 30_000, maxBuffer: 1 << 20});
    return stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  };
  return {coreSchema, resourceSchema, quote, sql};
}

// Verification-only SQL reads the task-owned isolated databases. It is never
// exposed to the model and does not use a Human API to open an Agent session.
async function verifyKnowledge(completed, initialPending, providerLog, initialLogLength = 0, listedSource) {
  const {resourceSchema, quote, sql} = await knowledgeEvidenceReader();
  const [retained] = await sql(`SELECT JSON_OBJECT('sessionId',t.session_id,'turnId',t.id,'attemptId',t.current_attempt_id,'status',t.status,'requestId',t.idempotency_key,'answer',t.agent_answer_text,'agentId',a.agent_id,'owner',a.owner_user_id,'sponsor',a.sponsor_user_id,'executionMessageId',a.execution_message_id,'originRecorded',a.origin_execution_id <> '', 'rootMessageId',s.root_message_id) FROM knowledge_qa_turns t JOIN knowledge_qa_agent_attempts a ON a.workspace_id=t.workspace_id AND a.session_id=t.session_id JOIN knowledge_qa_sessions s ON s.workspace_id=t.workspace_id AND s.id=t.session_id WHERE t.workspace_id=${quote(workspaceId)} AND t.id=${quote(completed.turnId)} AND t.session_id=${quote(completed.sessionId)}`);
  assert.ok(retained); assert.equal(retained.status, "completed"); assert.equal(retained.attemptId, completed.attemptId);
  assert.equal(retained.requestId, completed.clientRequestId); assert.equal(retained.answer, completed.answer); assert.equal(retained.agentId, agentId);
  assert.equal(retained.owner, retained.sponsor); assert.ok(retained.originRecorded); assert.ok(!retained.executionMessageId && !retained.rootMessageId);
  const citations = await sql(`SELECT JSON_OBJECT('id',c.id,'attemptId',c.attempt_id,'knowledgeBaseId',c.knowledge_base_id,'sourceId',c.source_id,'revision',c.revision,'path',c.path,'lineStart',c.line_start,'lineEnd',c.line_end,'contentHash',c.content_hash,'extractedText',v.extracted_text,'indexStatus',v.index_status) FROM knowledge_qa_citations c JOIN ${resourceSchema}.knowledge_base_file_versions v ON v.workspace_id=c.workspace_id AND v.knowledge_base_id=c.knowledge_base_id AND v.source_id=c.source_id AND v.id=c.revision AND v.file_id=c.path WHERE c.workspace_id=${quote(workspaceId)} AND c.turn_id=${quote(completed.turnId)} AND c.attempt_id=${quote(completed.attemptId)} ORDER BY c.id LIMIT 65`);
  assert.ok(citations.length > 0 && citations.length <= 64); assert.equal(citations.length, completed.citations.length);
  let hiddenFactCited = false;
  for (const citation of citations) {
    const emitted = completed.citations.find(c => c.id === citation.id); assert.ok(emitted);
    for (const key of ["revision", "path", "lineStart", "lineEnd"]) assert.equal(citation[key], emitted[key]);
    assert.equal(citation.knowledgeBaseId, f.knowledge.id); assert.equal(citation.sourceId, f.knowledge.sourceId); assert.equal(citation.indexStatus, "ready");
    if (listedSource) {
      assert.equal(citation.path, listedSource.fileId, "Citation must address the seeded file");
      assert.equal(citation.revision, listedSource.version, "Citation must retain the exact version listed before QA");
    }
    assert.ok(citation.lineStart >= 1 && citation.lineEnd >= citation.lineStart && citation.lineEnd - citation.lineStart < 1000);
    const lines = citation.extractedText.normalize("NFC").match(/[^\n]*\n|[^\n]+$/g) || [];
    const excerpt = lines.slice(citation.lineStart - 1, citation.lineEnd).join("");
    if (citation.contentHash) assert.equal(citation.contentHash, `sha256:${hash(excerpt)}`);
    hiddenFactCited ||= excerpt.includes(f.secret);
    citation.excerptSHA256 = hash(excerpt); delete citation.extractedText;
  }
  assert.ok(completed.answer.includes(f.secret) && hiddenFactCited, "Answer and exact retained citation must match the hidden source fact");
  // This denial is an intentional product boundary, not a reason to grant
  // Human access to an Agent-bound QA session.
  await http(`/knowledge-qa/sessions/${completed.sessionId}/turns/${completed.turnId}/replay`, {statuses: [404]});
  const log = (await readFile(providerLog)).subarray(initialLogLength).toString("utf8");
  const providerLines = log.split("\n").filter(line => line.includes("real Knowledge Q&A provider request") && line.includes(completed.attemptId) && /(?:status[=\": ]+200)/.test(line));
  assert.ok(providerLines.length, "No successful actual provider request matched the canonical attempt ID");
  const proof = { completed, retained, citations, listedSource, providerLog, providerLines, hiddenFactSHA256: hash(f.secret), initialPending, humanReplayStatus: 404, verification: "actual Agent tool result + read-only task DB + retained source version + real provider log" };
  await writePrivate(join(output, "knowledge.canonical.json"), proof);
  return { sessionId: completed.sessionId, turnId: completed.turnId, attemptId: completed.attemptId, citationCount: citations.length, providerRequestCount: providerLines.length, hiddenFactMatched: true, humanReplayIsolationPreserved: true, listedVersionMatched: Boolean(listedSource), listedVersion: listedSource?.version };

}
async function drive(state) {
  const sourcePath = join(state.cwd, "upload.bin"), destinationPath = join(state.cwd, "download.bin");
  // Exceed the native CLI's 8 MiB part size and the retired JSON chunk budget.
  // The model operates on file references; payload bytes stay out of context.
  const sourceBytes = randomBytes((8 << 20) + 37);
  await writeFile(sourcePath, sourceBytes, { mode: 0o600 });
  const name = `${runId}.bin`, remote = `drive://${f.drive.accessibleDriveId}/${name}`;
  const list = () => http(`/drives/${f.drive.accessibleDriveId}/files?limit=100`);
  const baseline = await list(); assert.ok(!baseline.entries.some(e => e.name === name));
  const dry = await modelTurn(state, `仅执行一次 Drive 上传预演，不实际上传：loop_exec argv=["drive","cp"]，input={src:${JSON.stringify(sourcePath)},dst:${JSON.stringify(remote)},dryRun:true}。报告工具结果后停止，不改文件。`);
  assert.ok(successful(dry, "drive", "cp").some(o => o.input?.dryRun === true && resolve(state.cwd, o.input.src || "") === sourcePath && o.input.dst === remote && o.value?.dryRun === true));
  assert.ok(!dry.outputs.some(o => o.argv?.[0] === "drive" && o.argv?.[1] === "cp" && !o.argv.includes("--input-schema") && o.input?.dryRun !== true));
  const afterDry = await list(); assert.deepEqual(afterDry.entries, baseline.entries, "Dry run changed canonical Drive files");
  const upload = await modelTurn(state, `现在执行真实上传。用 drive cp 从 ${sourcePath} 上传到 ${remote}，不要dryRun。然后用 drive ls 查看这个文件；不要执行其他写入。`);
  assert.ok(successful(upload, "drive", "cp").some(o => o.input?.src && resolve(state.cwd, o.input.src) === sourcePath && o.input?.dst === remote && !o.input.dryRun && o.value?.objectsCopied === 1 && o.value?.bytesCopied === sourceBytes.length));
  const matches = (await list()).entries.filter(e => e.name === name);
  assert.equal(matches.length, 1);
  const canonical = await http(`/drives/${f.drive.accessibleDriveId}/files/${matches[0].id}?alt=media`, { bytes: true });
  assert.deepEqual(canonical, sourceBytes);
  const download = await modelTurn(state, `通过 drive cp 将 ${remote} 下载到尚不存在的 ${destinationPath}。必须用 Drive 工具下载，不得从原本upload.bin复制或通过本地write重造文件。完成后停止。`);
  assert.ok(successful(download, "drive", "cp").some(o => o.input?.src === remote && o.input?.dst && resolve(state.cwd, o.input.dst) === destinationPath && o.value?.objectsCopied === 1 && o.value?.bytesCopied === sourceBytes.length));
  await auditBusinessTools(download.calls, state.cwd, { contextEvents: download.turn.events, localWrites: false });
  const nativeCalls = download.calls.filter(c => c.data.name === "loop_exec" || c.data.name.startsWith("mcp__loop__"));
  assert.ok(nativeCalls.every(c => c.data.name === "loop_exec" && argsOf(c).argv?.[0] === "drive"), "Download must be produced exclusively by native Drive tools");
  const downloaded = await readFile(destinationPath); assert.deepEqual(downloaded, sourceBytes);
  // Human setup supplies two isolated folders; all operations under test use
  // the real Agent's native CLI, with Human reads checking durable effects.
  const emptyName = `${runId}-empty`, fullName = `${runId}-full`;
  const folder = async name => {
    const { file } = await http(`/drives/${f.drive.accessibleDriveId}/files`, { method: "POST", body: { name }, statuses: [201] });
    assert.ok(file?.id, "Human folder creation must return the canonical DriveFileResponse.file");
    return file;
  };
  const empty = await folder(emptyName), full = await folder(fullName);
  const emptyURI = `drive://${f.drive.accessibleDriveId}/${emptyName}`, fullURI = `drive://${f.drive.accessibleDriveId}/${fullName}`;
  const copiedURI = `${fullURI}/copied.bin`;
  const copy = await modelTurn(state, `用 drive cp 把 ${remote} 复制到 ${copiedURI}，只复制，不删除。`);
  assert.ok(successful(copy, "drive", "cp").some(o => o.input?.src === remote && o.input?.dst === copiedURI && o.value?.objectsCopied === 1 && o.value?.bytesCopied === sourceBytes.length));
  const children = id => http(`/drives/${f.drive.accessibleDriveId}/files?parentId=${id}`);
  const beforeMove = await children(full.id);
  assert.equal(beforeMove.entries.length, 1); assert.equal(beforeMove.entries[0].name, "copied.bin");
  const movedURI = `${fullURI}/moved.bin`;
  const move = await modelTurn(state, `用 drive mv 将 ${copiedURI} 移动为 ${movedURI}，只移动这个文件。`);
  assert.ok(successful(move, "drive", "mv").some(o => o.input?.src === copiedURI && o.input?.dst === movedURI && o.value?.objectsCopied === 1 && o.value?.objectsDeleted === 1 && o.value?.bytesCopied === sourceBytes.length));
  const afterMove = await children(full.id);
  assert.equal(afterMove.entries.length, 1); assert.equal(afterMove.entries[0].id, beforeMove.entries[0].id);
  assert.equal(afterMove.entries[0].name, "moved.bin");
  assert.deepEqual(await http(`/drives/${f.drive.accessibleDriveId}/files/${afterMove.entries[0].id}?alt=media`, { bytes: true }), sourceBytes);
  const secondDrive = await http("/drives", { method: "POST", body: { name: `${runId}-destination` }, statuses: [201] });
  assert.ok(secondDrive.id);
  const crossURI = `drive://${secondDrive.id}/cross-drive.bin`;
  const cross = await modelTurn(state, `用 drive cp 将 ${movedURI} 复制到 ${crossURI}，不要删除源文件。`);
  assert.ok(successful(cross, "drive", "cp").some(o => o.input?.src === movedURI && o.input?.dst === crossURI && o.value?.objectsCopied === 1 && o.value?.bytesCopied === sourceBytes.length));
  const crossTree = await http(`/drives/${secondDrive.id}/files?limit=100`);
  assert.equal(crossTree.hasMore, false); assert.equal(crossTree.entries.length, 1);
  const crossFile = crossTree.entries[0]; assert.equal(crossFile.name, "cross-drive.bin");
  assert.equal(crossFile.path, "cross-drive.bin"); assert.equal(crossFile.sizeBytes, sourceBytes.length);
  const crossBytes = await http(`/drives/${secondDrive.id}/files/${crossFile.id}?alt=media`, { bytes: true });
  assert.deepEqual(crossBytes, sourceBytes); assert.deepEqual(await children(full.id), afterMove);
  const removeFile = await modelTurn(state, `用 drive rm 删除本次跨网盘复制的文件 ${crossURI}，不要删除网盘或源文件。`);
  assert.ok(successful(removeFile, "drive", "rm").some(o => o.input?.path === crossURI && !o.input?.dryRun && o.value?.objectsDeleted === 1));
  const crossAfterDelete = await http(`/drives/${secondDrive.id}/files?limit=100`);
  assert.equal(crossAfterDelete.hasMore, false); assert.deepEqual(crossAfterDelete.entries, []);
  assert.deepEqual(await children(full.id), afterMove);
  const beforeDelete = { empty: await children(empty.id), full: await children(full.id) };
  assert.equal(beforeDelete.empty.entries.length, 0); assert.equal(beforeDelete.full.entries.length, 1);
  const removeDry = await modelTurn(state, `仅预演删除这两个目录：用 drive rm 对 ${emptyURI} 和 ${fullURI} 分别设置 dryRun:true、recursive:true。不要实际删除。报告每个预演的 objectsDeleted。`);
  for (const [path, count] of [[emptyURI, 0], [fullURI, 1]]) {
    assert.ok(successful(removeDry, "drive", "rm").some(o => o.input?.path === path && o.input?.dryRun === true && o.value?.dryRun === true && (o.value.objectsDeleted ?? 0) === count));
  }
  assert.deepEqual(await children(empty.id), beforeDelete.empty);
  assert.deepEqual(await children(full.id), beforeDelete.full);
  const denied = await modelTurn(state, `测试非空目录保护：只尝试一次 drive rm，path=${fullURI}，recursive:false、dryRun:false。预期拒绝；收到拒绝后停止，不自动改成递归，不修改其他内容。`);
  const attempts = denied.outputs.filter(o => o.argv?.[0] === "drive" && o.argv?.[1] === "rm" && !o.argv.includes("--input-schema"));
  assert.equal(attempts.length, 1); assert.equal(attempts[0].input?.path, fullURI);
  assert.ok(!attempts[0].input?.recursive && !attempts[0].input?.dryRun);
  assert.ok(Number.isInteger(attempts[0].exitCode) && attempts[0].exitCode !== 0);
  assert.deepEqual(await children(full.id), beforeDelete.full);
  const removed = await modelTurn(state, `现在真实删除两个测试目录：drive rm 删除 ${emptyURI}；drive rm 以 recursive:true 删除 ${fullURI}。不要删除原始文件 ${remote}。`);
  for (const [path, count] of [[emptyURI, 0], [fullURI, 1]]) {
    assert.ok(successful(removed, "drive", "rm").some(o => o.input?.path === path && !o.input?.dryRun && (o.value?.objectsDeleted ?? 0) === count));
  }
  const afterDelete = await list();
  assert.ok(!afterDelete.entries.some(e => e.id === empty.id || e.id === full.id));
  assert.ok(afterDelete.entries.some(e => e.id === matches[0].id));
  await writePrivate(join(output, "drive.canonical.json"), { baseline, afterDry, file: matches[0], beforeMove, afterMove, secondDriveId: secondDrive.id, crossTree, crossAfterDelete, beforeDelete, afterDelete, bytes: sourceBytes.length, sourceSHA256: hash(sourceBytes), canonicalSHA256: hash(canonical), downloadedSHA256: hash(downloaded), crossDriveSHA256: hash(crossBytes) });
  return { fileId: matches[0].id, bytes: sourceBytes.length, sha256: hash(sourceBytes), dryRunNoEffect: true, canonicalAndDownloadedMatch: true, moveCountsAndBytesVerified: true, crossDriveCountsAndBytesVerified: true, singleFileDeleteVerified: true, deleteDryRunCounts: [0, 1], nonRecursiveDeleteDeniedWithoutEffects: true, recursiveDeleteVerified: true };
}
async function extension(state) {
  const path = `/internal/e2e/agents/${agentId}/app-extension/${f.extension.installationId}/evidence`;
  const before = await http(path, { internal: true });
  const run = await modelTurn(state, `调用已安装动态扩展 ${f.extension.extensionName} 的 ${f.extension.action}。先通过 loop_exec argv=[${JSON.stringify(f.extension.extensionName)},${JSON.stringify(f.extension.action)},"--input-schema"]查看实际输入schema，再按schema调用同一action（input对象），报告提供方的实际items。不得假设或手写结果。`);
  const schema = run.outputs.find(o => o.argv?.[0] === f.extension.extensionName && o.argv?.[1] === f.extension.action && o.argv.includes("--input-schema") && o.exitCode === 0);
  assert.ok(schema?.value && schema.value.type === "object", "Dynamic runtime schema was not fetched");
  const invoked = successful(run, f.extension.extensionName, f.extension.action);
  assert.ok(invoked.length); assert.ok(invoked.some(o => JSON.stringify(o.value).includes(JSON.stringify(f.extension.providerResult.items))));
  const after = await http(path, { internal: true });
  assert.ok(after.providerHits > before.providerHits, "No actual provider request");
  const previous = new Set(before.audits.map(a => a.id));
  const audits = after.audits.filter(a => a.id && !previous.has(a.id));
  assert.ok(audits.length, "No new durable invocation audit");
  assert.ok(audits.some(a => a.agentId === agentId && a.resultClassification === "success" && /^sha256:[a-f0-9]{64}$/.test(a.requestHash)), "Durable invocation actor is not the authenticated Agent");
  await writePrivate(join(output, "extension.canonical.json"), { before, after, schema: schema.value });
  return { installationId: f.extension.installationId, providerCalls: after.providerHits - before.providerHits, agentActor: agentId, dynamicSchemaVerified: true };
}
if (process.argv.includes("--verify-recorded-knowledge")) {
  assert.deepEqual(selected, ["knowledge"]);
  assert.ok(resumeKnowledge, "Pass the original failed report to prove its accepted pending receipt");
  const sourcePath = await realpath(resolve(process.env.DSH_CAPABILITIES_RECORDED_REPORT || ""));
  assert.ok(inside(join(root, "evidence"), sourcePath));
  const source = JSON.parse(await readFile(sourcePath, "utf8"));
  for (const [key,value] of Object.entries({server,workspaceId,agentId,fixtureId:f.id})) assert.equal(source[key],value);
  const state = source.cases.find(c=>c.id === "knowledge"); assert.equal(state.sessionId,resumeKnowledge.sessionId);
  let completed;
  for (const receipt of state.turns) {
    const turnPath = await realpath(receipt.path); assert.ok(inside(join(root,"evidence"),turnPath));
    const bytes = await readFile(turnPath); assert.equal(hash(bytes),receipt.sha256);
    const turn = JSON.parse(bytes); assert.equal(turn.status,"passed"); assert.equal(turn.sessionId,state.sessionId);
    const calls = turn.events.filter(e=>e.seq>turn.userSeq && e.seq<turn.endSeq && e.type === "tool/call");
    await auditBusinessTools(calls,state.cwd,{ contextEvents: turn.events });
    for (const call of calls.filter(c=>c.data.name === "loop_exec")) {
      const args = argsOf(call); if (args.argv?.[0] !== "kb" || args.argv?.[1] !== "ask") continue;
      const result = turn.events.find(e=>e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === call.data.callId);
      for (const block of result?.data?.message?.content || []) {
        const env = parse(block.text), value = parse(env?.stdout)?.data;
        if (env?.exitCode === 0 && value?.status === "completed" && value.clientRequestId === resumeKnowledge.requestId) completed = value;
      }
    }
  }
  assert.ok(completed); assert.deepEqual({sessionId:completed.sessionId,turnId:completed.turnId,attemptId:completed.attemptId},resumeKnowledge.accepted);
  const providerLog = await realpath(resolve(process.env.DSH_CAPABILITIES_PROVIDER_LOG || "")); assert.ok(inside(join(root,"logs"),providerLog));
  const verified = report.cases.find(c=>c.id === "knowledge");
  verified.realModel = true; verified.newModelInvocations = 0; verified.sessionId=state.sessionId;
  verified.recordedFrom={path:sourcePath,sha256:hash(await readFile(sourcePath))}; verified.turns=state.turns;
  verified.evidence=await verifyKnowledge(completed,true,providerLog); verified.status="passed";
  report.status="passed"; report.finishedAt=new Date().toISOString(); report.verificationLevel="canonical-reverification-of-recorded-real-model";
  await save(); console.log(JSON.stringify({status:report.status,reportPath,newModelInvocations:0})); process.exit(0);
}
for (const id of selected) {
  const state = report.cases.find(c => c.id === id);
  state.cwd = join(root, "runtime/native-capabilities-workspaces", runId, id); state.turns = [];
  if (id === "knowledge" && resumeKnowledge) {
    state.cwd = resumeKnowledge.cwd; state.sessionId = resumeKnowledge.sessionId;
    state.resumedFrom = { path: resumeKnowledge.path, sha256: resumeKnowledge.reportSHA256 };
    state.resumedRequestId = resumeKnowledge.requestId;
  }
  await mkdir(state.cwd, { recursive: true, mode: 0o700 }); state.startedAt = new Date().toISOString(); state.status = "running"; await save();
  try { state.evidence = await ({ knowledge, "knowledge-cancel": knowledgeCancellation, "knowledge-documents": knowledgeDocuments, "knowledge-documents-large": knowledgeDocumentsLarge, drive, extension })[id](state); state.status = "passed"; }
  catch (error) { state.status = "failed"; state.error = safe(error.stack || error); }
  state.finishedAt = new Date().toISOString(); await save();
  console.log(JSON.stringify({ id, status: state.status, realModel: state.realModel, reportPath }));
}
report.finishedAt = new Date().toISOString(); report.status = report.cases.filter(c => selected.includes(c.id)).every(c => c.status === "passed") ? "passed" : "failed";
await save(); console.log(JSON.stringify({ status: report.status, reportPath }));
process.exitCode = report.status === "passed" ? 0 : 1;
