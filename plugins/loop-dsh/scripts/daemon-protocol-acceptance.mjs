#!/usr/bin/env node
/**
 * Real isolated Loop Server + daemon protocol acceptance (no model calls).
 * DSH_PROTOCOL_ROOT must name the acceptance directory containing runtime/
 * test-account.json, dsh-home/loop-dsh/config-v3.json and loop-home/dsh-daemon/run/daemon.json.
 * Optional DSH_PROTOCOL_LOOP_PORT (33329), DSH_PROTOCOL_RUN_ID.
 * Coordinate a stable window: this script never restarts/attaches a host, rotates
 * the live OAuth refresh token, or changes the main Agent binding. It writes only
 * uniquely named synthetic host sessions and non-mention messages to the owner's
 * Agent DM. Records remain for inspection. A separate OAuth grant is revoked.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

assert.ok(process.env.DSH_PROTOCOL_ROOT, "DSH_PROTOCOL_ROOT must name the isolated acceptance root");
const root = await realpath(resolve(process.env.DSH_PROTOCOL_ROOT));
const expectedServer = `http://127.0.0.1:${process.env.DSH_PROTOCOL_LOOP_PORT || "33329"}`;
const runId = process.env.DSH_PROTOCOL_RUN_ID || `${Date.now()}-${randomUUID().slice(0, 8)}`;
assert.match(runId, /^[a-zA-Z0-9_-]+$/, "Run ID must be filename-safe");
const evidence = join(root, "evidence", `daemon-protocol-${runId}`);
await mkdir(evidence, { recursive: true, mode: 0o700 });
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const account = await readJson(join(root, "runtime/test-account.json"));
const configPath = join(root, "runtime/dsh-home/loop-dsh/config-v3.json");
const receiptPath = join(root, "runtime/loop-home/dsh-daemon/run/daemon.json");
const config = await readJson(configPath);
const receipt = await readJson(receiptPath);
const baseURL = receipt.baseURL || receipt.baseUrl || receipt.base_url;
const controlToken = receipt.controlToken || receipt.control_token;
const instanceId = receipt.instanceId || receipt.instance_id;
const serverURL = config.loopServerUrl;
assert.equal(serverURL, expectedServer, "Refuse a remote/daily/unexpected Loop service");
assert.equal(resolve(config.loopConfigDir), join(root, "runtime/loop-home"));
const fingerprint = /^loop-dsh:[^:]+:([a-f0-9]{64})$/.exec(receipt.owner?.id);
assert.ok(fingerprint, "Plugin-owned receipt required");
const binaryPath = join(config.loopConfigDir, "dsh-daemon/bin", fingerprint[1], process.platform === "win32" ? "loop.exe" : "loop");
assert.ok(config.enabled !== false && config.binding, "Connected isolated plugin required");
assert.equal(config.binding.serverUrl, serverURL);
const daemonURL = new URL(baseURL);
assert.equal(daemonURL.protocol, "http:");
assert.equal(daemonURL.hostname, "127.0.0.1", "Daemon must use numeric local loopback");
assert.ok(daemonURL.port && !daemonURL.username && !daemonURL.password && !daemonURL.search && !daemonURL.hash);
assert.equal(daemonURL.pathname, "/");
assert.ok(controlToken && instanceId && Number.isInteger(receipt.pid) && receipt.pid > 0);
const command = (await promisify(execFile)("ps", ["-p", String(receipt.pid), "-o", "command="])).stdout.trim();
assert.ok(command.includes(binaryPath) && /\bdaemon\b/.test(command), "Receipt process must belong to this isolated run");
const humanToken = account.session?.accessToken;
assert.ok(humanToken, "Private test-account.json must contain a Human session");
const workspaceId = config.binding.workspaceId;
const agentId = config.binding.agentId;
const agentMemberId = config.binding.memberId;
const ownerMemberId = account.workspaces?.find(item => item.id === workspaceId)?.memberId;
assert.ok(ownerMemberId && agentMemberId, "Expected owner and Agent member identities");
if (config.binding.ownerMemberId) assert.equal(config.binding.ownerMemberId, ownerMemberId);
const target = `dm:@${ownerMemberId}`;
const workspacePath = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;
const runtimePath = "/api/internal/runtimes/deepseek-harness";
const secrets = new Set([account.password, humanToken, account.session?.refreshToken, config.oauth?.refreshToken, controlToken].filter(Boolean));
const redact = value => {
  let text = String(value);
  for (const secret of secrets) if (typeof secret === "string" && secret.length > 7) text = text.split(secret).join("[redacted]");
  return text.replace(/([?&](?:code|token|state)=)[^&\s]+/gi, "$1[redacted]");
};
const report = {
  runId, startedAt: new Date().toISOString(), verificationLevel: "real-daemon-protocol",
  realServer: true, realDaemon: true, realDshAttached: false, realModel: false,
  serverURL, daemonBaseURL: baseURL, daemonInstanceId: instanceId, daemonPid: receipt.pid,
  workspaceId, agentId, target, binarySha256: createHash("sha256").update(await readFile(binaryPath)).digest("hex"),
  cases: [], preservedSyntheticSessions: [],
};
const plannedCases = [
  "control-token-and-origin", "real-host-remains-attached",
  "oauth-bootstrap-token-has-no-workspace-authority",
  "independent-local-bindings-and-canonical-authors",
  "same-client-message-replay-is-one-canonical-message",
  "privacy-survives-late-synced-request", "cwd-and-existing-main-binding-preserved",
];
const request = async (base, path, { method = "GET", headers = {}, body } = {}) => {
  const response = await fetch(`${base}${path}`, {
    method, headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  assert.ok(text.length <= (4 << 20), "Unexpectedly large protocol response");
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: response.status, data };
};
const daemon = (path, options = {}) => request(baseURL, `${runtimePath}${path}`, {
  ...options, headers: { "X-Loop-Control-Token": controlToken, ...options.headers },
});
const human = (path, options = {}) => request(serverURL, path, {
  ...options, headers: { Authorization: `Bearer ${humanToken}`, ...options.headers },
});
const requireStatus = (result, expected, label) => {
  assert.equal(result.status, expected, `${label}: HTTP ${result.status}, expected ${expected}`);
  return result.data;
};
const runCase = async (name, fn) => {
  const result = { name, status: "running" }; report.cases.push(result);
  const start = Date.now();
  try { Object.assign(result, await fn()); result.status = "pass"; }
  catch (error) { result.status = "fail"; result.error = redact(error.message || error); throw error; }
  finally { result.durationMs = Date.now() - start; }
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const bindings = async () => requireStatus(await daemon(`/bindings?agentId=${encodeURIComponent(agentId)}`), 200, "bindings").bindings;
const projectBinding = b => ({ agentId: b.agentId, loopScopeKey: b.loopScopeKey, dshSessionId: b.dshSessionId, cwd: b.cwd || "", syncMode: b.syncMode, target: b.target || "", scopeId: b.scopeId || "" });
let oauthRevoke;
let callback;
let initialBindings;
let scopeId;
let afterSeq = 0;
const markers = new Map();
const canonicalMessages = async () => {
  const page = requireStatus(await human(`${workspacePath}/scopes/${encodeURIComponent(scopeId)}/messages?after=${afterSeq}&limit=100`), 200, "canonical message readback");
  assert.ok(Array.isArray(page.messages), "Expected canonical messages array");
  assert.ok(!page.hasMore, "Unexpected concurrent traffic; use a quiet acceptance window");
  return page.messages;
};
const waitMessage = async (content, expectedMember) => {
  const expires = Date.now() + 30_000;
  while (Date.now() < expires) {
    const found = (await canonicalMessages()).filter(message => message.content === content);
    assert.ok(found.length <= 1, "Duplicate canonical message");
    if (found.length === 1) {
      const message = found[0];
      assert.equal(message.authorProfile?.memberId, expectedMember, "Canonical message author identity");
      markers.set(content, message.id);
      return { messageId: message.id, seq: message.seq, authorProfile: message.authorProfile };
    }
    await delay(200);
  }
  throw new Error("Timed out waiting for canonical synced message");
};
const session = suffix => ({
  id: `dsh-protocol-${runId}-${suffix}`,
  nextSequence: 1,
  cwd: join(root, "workspaces", `protocol-${runId}`, suffix),
});
const a = session("a"), b = session("b"), privateSession = session("private");
for (const item of [a, b, privateSession]) {
  assert.ok(isAbsolute(item.cwd)); await mkdir(item.cwd, { recursive: true });
  report.preservedSyntheticSessions.push({ dshSessionId: item.id, cwd: item.cwd });
}
const localInput = (item, suffix, role = "user") => ({
  agentId, dshSessionId: item.id, cwd: item.cwd, serverUrl: serverURL, workspaceId, target,
  expectedOwnerMemberId: config.binding.ownerMemberId, sourceSequence: item.nextSequence++,
  role, content: `Protocol acceptance ${runId} ${suffix}`,
  clientMessageId: `dsh-protocol-${runId}-${suffix}`, syncMode: "synced",
});
const submit = async input => {
  assert.ok(!input.content.includes("@") && !input.content.includes("/mentions/"), "Synthetic input must not mention anyone");
  const result = await daemon("/local-turns", { method: "POST", body: input });
  assert.ok([200, 202].includes(result.status), `local-turns: HTTP ${result.status}; ${redact(result.data?.error || "no error detail")}`);
  if (result.status === 202) {
    assert.equal(result.data.queued, true); assert.equal(result.data.synced, false);
  } else assert.equal(result.data.synced, true);
  return { httpStatus: result.status, queued: result.data.queued === true, synced: result.data.synced === true, messageId: result.data.messageId };
};
try {
  await runCase("control-token-and-origin", async () => {
    const outcomes = [];
    for (const endpoint of ["/status", "/attach"]) {
      for (const [kind, headers, expected] of [
        ["missing-token", {}, 401],
        ["wrong-token", { "X-Loop-Control-Token": "invalid-protocol-acceptance" }, 401],
        ["browser-origin", { "X-Loop-Control-Token": controlToken, Origin: expectedServer }, 403],
      ]) {
        const result = await request(baseURL, `${runtimePath}${endpoint}`, { headers });
        requireStatus(result, expected, `${kind} ${endpoint}`); outcomes.push({ endpoint, kind, httpStatus: result.status });
      }
    }
    return { outcomes };
  });
  await runCase("real-host-remains-attached", async () => {
    const status = requireStatus(await daemon("/status"), 200, "runtime status");
    assert.equal(status.attached, true); assert.equal(status.protocolVersion, 1);
    assert.equal(resolve(status.dshHome), join(root, "runtime/dsh-home"));
    assert.ok(status.capabilities.includes("session.prompt.idempotent"));
    report.realDshAttached = true;
    initialBindings = await bindings();
    return { hostVersion: status.hostVersion, protocolVersion: status.protocolVersion, activeStreams: status.activeStreams, mainBindingPresent: initialBindings.some(binding => binding.loopScopeKey === agentId) };
  });
  await runCase("oauth-bootstrap-token-has-no-workspace-authority", async () => {
    requireStatus(await human("/api/v1/workspaces"), 200, "Human workspace access");
    callback = createServer((_req, res) => { res.writeHead(400); res.end(); });
    await new Promise((resolve, reject) => { callback.once("error", reject); callback.listen(0, "127.0.0.1", resolve); });
    const redirectUri = `http://127.0.0.1:${callback.address().port}/oauth/callback`;
    const verifier = randomBytes(32).toString("base64url"); secrets.add(verifier);
    const state = randomBytes(24).toString("base64url"); secrets.add(state);
    const resource = `${serverURL}/api/v1/auth/oauth/bootstrap`;
    const registered = requireStatus(await request(serverURL, "/api/v1/auth/oauth/register", { method: "POST", body: {
      client_name: `DSH protocol acceptance ${runId}`, redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
    } }), 201, "OAuth client registration");
    const granted = requireStatus(await human("/api/v1/auth/oauth/authorize", { method: "POST", body: {
      responseType: "code", clientId: registered.client_id, redirectUri, workspaceId,
      resource, state, scope: "loop.machine.bootstrap offline_access",
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"), codeChallengeMethod: "S256",
      deviceLabel: `protocol-${runId}`, hostSource: "deepseek-harness",
    } }), 200, "OAuth isolated consent");
    const redirected = new URL(granted.redirectTo);
    assert.equal(redirected.origin + redirected.pathname, redirectUri);
    assert.equal(redirected.searchParams.get("state"), state);
    const code = redirected.searchParams.get("code"); assert.ok(code); secrets.add(code);
    const tokens = requireStatus(await request(serverURL, "/api/v1/auth/oauth/token", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({
        grant_type: "authorization_code", client_id: registered.client_id, code, redirect_uri: redirectUri, resource, code_verifier: verifier,
      }).toString(),
    }), 200, "OAuth PKCE exchange");
    secrets.add(tokens.access_token); secrets.add(tokens.refresh_token);
    oauthRevoke = { token: tokens.refresh_token || tokens.access_token, client_id: registered.client_id };
    const inspected = requireStatus(await request(serverURL, "/api/v1/auth/oauth/bootstrap/context?os=darwin&arch=arm64", { headers: { Authorization: `Bearer ${tokens.access_token}` } }), 200, "Valid bootstrap token context");
    assert.equal(inspected.workspaceId, workspaceId); assert.equal(inspected.memberId, ownerMemberId);
    const denied = await request(serverURL, `${workspacePath}/channels`, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    assert.ok([401, 403].includes(denied.status), `Bootstrap token must not read workspace API: HTTP ${denied.status}`);
    return { bootstrapContextStatus: 200, workspaceApiStatus: denied.status, scope: tokens.scope, independentGrant: true };
  });
  const dm = requireStatus(await human(`${workspacePath}/channels/dm`, { method: "POST", body: { agentId } }), 200, "Owner Agent DM");
  scopeId = dm.id; assert.ok(scopeId);
  const before = requireStatus(await human(`${workspacePath}/scopes/${encodeURIComponent(scopeId)}/messages?limit=1`), 200, "Baseline canonical messages");
  afterSeq = Math.max(0, ...before.messages.map(message => message.seq));
  report.scopeId = scopeId; report.afterSeq = afterSeq;
  const first = localInput(a, "a-user"), second = localInput(b, "b-assistant", "assistant");
  await runCase("independent-local-bindings-and-canonical-authors", async () => {
    const receiptA = await submit(first), receiptB = await submit(second);
    const canonicalA = await waitMessage(first.content, ownerMemberId);
    const canonicalB = await waitMessage(second.content, agentMemberId);
    const rows = await bindings();
    for (const item of [a, b]) {
      const binding = rows.find(row => row.dshSessionId === item.id);
      assert.ok(binding); assert.equal(binding.loopScopeKey, `${agentId}:host-session:${item.id}`);
      assert.equal(binding.cwd, item.cwd); assert.equal(binding.syncMode, "synced");
      assert.equal(binding.scopeId, scopeId);
    }
    return { receipts: [receiptA, receiptB], canonicalMessages: [canonicalA, canonicalB], bindings: rows.filter(row => [a.id, b.id].includes(row.dshSessionId)).map(projectBinding) };
  });
  await runCase("same-client-message-replay-is-one-canonical-message", async () => {
    const replay = await submit(first);
    await delay(1000);
    const found = (await canonicalMessages()).filter(message => message.content === first.content);
    assert.equal(found.length, 1); assert.equal(found[0].id, markers.get(first.content));
    return { replay, canonicalCount: found.length, canonicalMessageId: found[0].id };
  });
  await runCase("privacy-survives-late-synced-request", async () => {
    const saved = requireStatus(await daemon("/bindings", { method: "POST", body: { agentId, dshSessionId: privateSession.id, cwd: privateSession.cwd, syncMode: "local_only" } }), 200, "Private binding").binding;
    for (const mode of ["local_only", "synced"]) {
      const input = { ...localInput(privateSession, `private-${mode}`), syncMode: mode };
      const denied = requireStatus(await daemon("/local-turns", { method: "POST", body: input }), 200, "Private local-turns suppression");
      assert.equal(denied.synced, false); assert.equal(denied.syncMode, "local_only"); assert.ok(!denied.queued);
    }
    const persisted = (await bindings()).find(row => row.dshSessionId === privateSession.id);
    assert.equal(persisted.syncMode, "local_only"); assert.equal(persisted.loopScopeKey, saved.loopScopeKey); assert.equal(persisted.cwd, privateSession.cwd);
    await delay(500);
    assert.equal((await canonicalMessages()).filter(message => message.content.startsWith(`Protocol acceptance ${runId} private-`)).length, 0);
    return { binding: projectBinding(persisted), canonicalCount: 0, lateSyncedSuppressed: true };
  });
  await runCase("cwd-and-existing-main-binding-preserved", async () => {
    const wrongCwd = join(root, "workspaces", `protocol-${runId}`, "wrong");
    const bindingRejected = await daemon("/bindings", { method: "POST", body: { agentId, dshSessionId: a.id, cwd: wrongCwd, syncMode: "synced" } });
    requireStatus(bindingRejected, 400, "Conflicting binding cwd");
    const turnRejected = await daemon("/local-turns", { method: "POST", body: { ...localInput(a, "wrong-cwd"), cwd: wrongCwd } });
    requireStatus(turnRejected, 400, "Conflicting local-turn cwd");
    const modeOnly = requireStatus(await daemon("/bindings", { method: "POST", body: { agentId, dshSessionId: a.id, syncMode: "synced" } }), 200, "Mode-only binding update").binding;
    assert.equal(modeOnly.loopScopeKey, `${agentId}:host-session:${a.id}`); assert.equal(modeOnly.cwd, a.cwd);
    const rows = await bindings();
    for (const original of initialBindings) {
      assert.deepEqual(projectBinding(rows.find(row => row.loopScopeKey === original.loopScopeKey)), projectBinding(original), "Existing binding must not be overwritten");
    }
    if (!initialBindings.some(row => row.loopScopeKey === agentId)) assert.ok(!rows.some(row => row.loopScopeKey === agentId), "Local projection must not create an Agent main binding");
    assert.equal((await canonicalMessages()).filter(message => message.content === `Protocol acceptance ${runId} wrong-cwd`).length, 0);
    return { bindingRejectionStatus: bindingRejected.status, turnRejectionStatus: turnRejected.status, preservedExistingBindings: initialBindings.length, mainBindingUnchanged: true };
  });
  const finalMessages = await canonicalMessages();
  for (const [content, messageId] of markers) {
    const found = finalMessages.filter(message => message.content === content);
    assert.equal(found.length, 1); assert.equal(found[0].id, messageId);
  }
  const finalConfig = await readJson(configPath), finalReceipt = await readJson(receiptPath);
  assert.equal(finalConfig.binding?.agentId, agentId, "Concurrent identity change invalidates this run");
  assert.equal(finalConfig.connectionGeneration, config.connectionGeneration, "Concurrent connection mutation invalidates this run");
  assert.equal(finalReceipt.instanceId || finalReceipt.instance_id, instanceId, "Concurrent daemon restart invalidates this run");
  assert.equal(requireStatus(await daemon("/status"), 200, "Final attachment").attached, true);
  report.status = "pass";
} catch (error) {
  report.status = "fail"; report.error = redact(error.message || error);
  process.exitCode = 1;
} finally {
  if (oauthRevoke) {
    try {
      const revoked = await request(serverURL, "/api/v1/auth/oauth/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(oauthRevoke).toString() });
      assert.equal(revoked.status, 200, "Temporary OAuth grant cleanup"); report.temporaryOAuthGrantRevoked = true;
    } catch (error) { report.temporaryOAuthGrantRevoked = false; report.cleanupError = redact(error.message || error); report.status = "fail"; process.exitCode = 1; }
  }
  if (callback?.listening) await new Promise(resolve => callback.close(resolve));
  for (const name of plannedCases) {
    if (!report.cases.some(result => result.name === name)) report.cases.push({ name, status: "not-run", reason: "Earlier prerequisite failed" });
  }
  report.finishedAt = new Date().toISOString();
  report.counts = Object.fromEntries(["pass", "fail", "not-run", "running"].map(status => [status, report.cases.filter(result => result.status === status).length]));
  const encoded = redact(JSON.stringify(report, null, 2)) + "\n";
  const output = join(evidence, "report.json"); await writeFile(output, encoded, { mode: 0o600 }); await chmod(output, 0o600);
  process.stdout.write(JSON.stringify({ status: report.status, counts: report.counts, report: output, realModel: false }) + "\n");
}
