#!/usr/bin/env node
/** Prepare and verify a real owner-driven workspace switch in the isolated peer
 * Desktop. Follow with source-session-acceptance using DSH_SOURCE_PROFILE and
 * DSH_SOURCE_DISCOVER_WORKER_NAME=1 to verify name-based dispatch and replies. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditBusinessTools, BUSINESS_TOOL_GUIDANCE } from "./business-tool-audit.mjs";

assert.ok(process.env.DSH_BUSINESS_ROOT && process.env.DSH_TOPIC_PEER_PROFILE && process.env.DSH_PLAYWRIGHT_MODULE);
const root = await realpath(process.env.DSH_BUSINESS_ROOT), profile = await realpath(process.env.DSH_TOPIC_PEER_PROFILE);
assert.ok(profile.startsWith(join(root, "runtime") + "/"));
const json = async p => JSON.parse(await readFile(p, "utf8"));
const configPath = join(profile, "dsh/loop-dsh/config-v3.json"), before = await json(configPath);
assert.equal(before.loopServerUrl, "http://127.0.0.1:33429"); assert.equal(resolve(before.loopConfigDir), join(profile, "loop"));
const account = await json(join(profile, "account.json")), mainBefore = await json(join(root, "runtime/dsh-home/loop-dsh/config-v3.json"));
const server = before.loopServerUrl, id = `fresh-workspace-${Date.now()}-${randomUUID().slice(0, 6)}`;
const output = join(root, "evidence", id); await mkdir(output, { recursive: true, mode: 0o700 });
const report = { id, status: "running", startedAt: new Date().toISOString(), oldBinding: before.binding, cases: [] };
const secrets = [account.password, account.session.accessToken, account.session.refreshToken, before.oauth?.refreshToken].filter(Boolean);
const safe = s => secrets.reduce((s, secret) => s.split(secret).join("[redacted]"), String(s)).replace(/([?&](?:token|code|state)=)[^&\s]+/g, "$1[redacted]");
const save = async () => writeFile(join(output, "report.json"), safe(JSON.stringify(report, null, 2)) + "\n", { mode: 0o600 });
const api = async (path, { workspaceId, method = "GET", body } = {}) => {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  const r = await fetch(server + (workspaceId ? `/api/v1/workspaces/${workspaceId}` : "/api/v1") + path, {
    method, headers: { Authorization: `Bearer ${account.session.accessToken}`, "Content-Type": "application/json" },
    redirect: "error", signal: AbortSignal.timeout(20000), body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(r.ok, `${method} ${path}: HTTP ${r.status}`); return r.status === 204 ? null : r.json();
};
const launchPath = join(profile, "dsh-launch-url.txt"), launch = new URL((await readFile(launchPath, "utf8")).trim());
assert.equal(launch.hostname, "127.0.0.1"); const exchange = await fetch(launch, { redirect: "manual" }); assert.equal(exchange.status, 303);
const cookie = exchange.headers.get("set-cookie").split(";", 1)[0]; await exchange.arrayBuffer();
async function rpc(method, request) {
  const rpcId = randomUUID(), args = method === "session/list" ? { _request: request } : { request };
  const r = await fetch(new URL(`/api/${method}`, launch), { method: "POST", headers: { cookie, "Content-Type": "application/json" },
    redirect: "error", signal: AbortSignal.timeout(20000), body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args } }) });
  assert.equal(r.status, 200); const d = await r.json(); assert.equal(d.result?.ok, true, d.result?.error?.message); return d.result.value;
}
const { chromium } = await import(pathToFileURL(resolve(process.env.DSH_PLAYWRIGHT_MODULE)).href);
let desktop, browser;
try {
  const deadline = Date.now() + 180000;
  for (;;) {
    const active = (await rpc("session/list", {})).items.filter(s => s.running);
    if (!active.length) break;
    assert.ok(Date.now() < deadline, "Peer still has active work; refuse to switch its identity");
    await new Promise(r => setTimeout(r, 1000));
  }
  const workerName = `${id}-musician`;
  const previousWorker = await api("/agents", { workspaceId: before.binding.workspaceId, method: "POST", body: {
    name: workerName, machineId: before.binding.machineId, runtime: "deepseek-harness", model: "host-default", sessionMode: "conversation", isSuperAgent: false,
  } });
  assert.ok(previousWorker.id); report.previousWorker = { id: previousWorker.id, memberId: previousWorker.memberId, name: workerName };
  const workspace = await api("/workspaces", { method: "POST", body: { name: `${id}-new` } });
  assert.ok(workspace.id && workspace.memberId); assert.notEqual(workspace.id, before.binding.workspaceId);
  report.workspace = { id: workspace.id, memberId: workspace.memberId }; await save();
  desktop = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.DSH_CLEAN_CDP_PORT || "33452"}`);
  const page = desktop.contexts()[0].pages().find(p => p.url().startsWith("dsh-app:")); assert.ok(page); page.setDefaultTimeout(30000);
  const panel = page.locator('section[aria-label="Loop"]');
  if (!await panel.isVisible()) {
    await page.getByRole("button", { name: "Account menu", exact: true }).click(); await page.getByText("Settings", { exact: true }).click();
    await page.getByText("Loop", { exact: true }).click();
  }
  await panel.getByRole("button", { name: "Disconnect", exact: true }).click();
  await panel.getByRole("button", { name: "Disconnect", exact: true }).click();
  await panel.getByRole("button", { name: "Sign in to Loop", exact: true }).waitFor();
  await panel.getByRole("button", { name: "Sign in to Loop", exact: true }).click();
  const link = panel.getByRole("link", { name: "Open authorization in browser" });
  const authorization = await link.getAttribute("href");
  assert.equal(new URL(authorization).origin, server);
  assert.equal(await panel.locator("iframe").count(), 0);
  browser = await chromium.launch({ channel: "chrome" });
  const auth = await browser.newPage();
  await auth.goto(authorization);
  const email = auth.locator('input[name="email"]');
  const allow = auth.getByRole("button", { name: "Allow connection", exact: true });
  await Promise.race([email.waitFor(), allow.waitFor()]);
  if (await email.isVisible()) {
    await email.fill(account.email);
    await auth.locator('input[name="password"]').fill(account.password);
    await auth.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  await auth.getByRole("combobox").click();
  await auth.getByRole("option", { name: workspace.name, exact: false }).click();
  await auth.getByRole("button", { name: "Allow connection", exact: true }).waitFor();
  await auth.screenshot({ path: join(output, "new-workspace-oauth-consent.png") });
  await auth.getByRole("button", { name: "Allow connection", exact: true }).click();
  await panel.getByText("● Connected", { exact: true }).waitFor({ timeout: 180000 });
  const after = await json(configPath); assert.equal(after.binding.workspaceId, workspace.id);
  assert.notEqual(after.binding.agentId, before.binding.agentId); assert.notEqual(after.binding.machineId, before.binding.machineId);
  assert.equal(after.binding.ownerMemberId, workspace.memberId);
  assert.deepEqual((await json(join(root, "runtime/dsh-home/loop-dsh/config-v3.json"))).binding, mainBefore.binding);
  report.newBinding = after.binding; report.cases.push({ name: "same-human-creates-new-workspace-and-authorizes-new-binding", status: "passed" });
  await page.screenshot({ path: join(output, "new-workspace-connected.png") }); await save();
  const cwd = join(root, "workspaces", id, "empty-new-directory"); await mkdir(cwd, { recursive: true });
  const { sessionId } = await rpc("session/create", { cwd });
  const turnPath = join(output, "empty-directory.private-turn.json"), scripts = dirname(fileURLToPath(import.meta.url));
  const env = { ...process.env, DSH_LAUNCH_URL_FILE: launchPath, DSH_SESSION_ID: sessionId, DSH_TEST_CWD: cwd,
    DSH_TEST_PROVIDER: "deepseek-official", DSH_TEST_MODEL: "deepseek-v4-pro", DSH_TEST_COMPLETION_ONLY: "1", DSH_TEST_REPORT: turnPath, DSH_TEST_TIMEOUT_MS: "300000",
    DSH_TEST_PROMPT: `只读查询当前Loop工作区的Agent目录，查找名称“${workerName}”。报告当前工作区内是否存在；不要创建或修改对象。${BUSINESS_TOOL_GUIDANCE}` };
  delete env.DSH_BASE_URL; delete env.DSH_AUTH_COOKIE_FILE; delete env.DSH_TEST_EXPECT;
  const code = await new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(scripts, "live-host-turn.mjs")], { env, stdio: ["ignore", "ignore", "ignore"] });
    child.once("error", fail); child.once("exit", done);
  });
  const turn = await json(turnPath); assert.equal(code, 0, turn.error); assert.equal(turn.status, "passed");
  const calls = turn.events.filter(e => e.type === "tool/call"); await auditBusinessTools(calls, cwd, { contextEvents: turn.events });
  const results = calls.flatMap(call => {
    const a = typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
    if (call.data.name !== "loop_exec" || a.argv?.[0] !== "workspace" || a.argv?.[1] !== "list" || a.input?.kind !== "agents" || a.input.query !== workerName) return [];
    const event = turn.events.find(e => e.type === "tool/result" && (e.data?.callId ?? e.data?.message?.toolCallId) === call.data.callId);
    return (event?.data?.message?.content || event?.data?.content || []).flatMap(b => { try { const r = JSON.parse(b.text); return r.exitCode === 0 ? [JSON.parse(r.stdout).data] : []; } catch { return []; } });
  });
  assert.ok(results.length); for (const r of results) assert.deepEqual(r.agents, []);
  report.cases.push({ name: "real-model-new-folder-directory-excludes-old-workspace-worker", status: "passed", sessionId, turnPath });
  const worker = await api("/agents", { workspaceId: workspace.id, method: "POST", body: {
    name: workerName, machineId: after.binding.machineId, runtime: "deepseek-harness", model: "host-default", sessionMode: "conversation", isSuperAgent: false,
    description: "Real isolated musician. Follow the exact discussion request in your own identity and return a result to the stated target. End the turn when finished.",
  } });
  assert.ok(worker.id && worker.memberId); assert.notEqual(worker.id, previousWorker.id);
  await writeFile(join(profile, "source-fixtures.json"), JSON.stringify({ extendedReady: true, workspaceId: workspace.id, agentId: after.binding.agentId,
    agentMemberId: after.binding.memberId, worker: { id: worker.id, memberId: worker.memberId, name: workerName }, previousWorkspaceWorkerId: previousWorker.id }, null, 2) + "\n", { mode: 0o600 });
  account.workspaces = await api("/workspaces"); await writeFile(join(profile, "account.json"), JSON.stringify(account, null, 2) + "\n", { mode: 0o600 });
  report.newWorker = { id: worker.id, memberId: worker.memberId, name: workerName };
  report.status = "prepared-and-directory-verified"; report.remaining = "Run source-session-acceptance with this profile and name discovery to verify actual new-workspace dispatch and callbacks";
} catch (e) { report.status = "failed"; report.error = safe(e.message); process.exitCode = 1; }
finally { await browser?.close(); await desktop?.close(); report.finishedAt = new Date().toISOString(); await save(); }
console.log(JSON.stringify({ status: report.status, report: join(output, "report.json"), error: report.error }));
