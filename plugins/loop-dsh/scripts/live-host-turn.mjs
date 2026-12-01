#!/usr/bin/env node
/**
 * Real DSH public-API acceptance driver; no host imports or model mocks.
 * DSH_LAUNCH_URL_FILE: private file containing the tokenized `dsh web` launch URL.
 * Or DSH_BASE_URL + DSH_AUTH_COOKIE_FILE: an already authenticated browser cookie.
 * DSH_TEST_CWD: directory for a newly created session (required unless DSH_SESSION_ID).
 * Optional: DSH_SESSION_ID, DSH_TEST_PROMPT, DSH_TEST_EXPECT, DSH_TEST_TIMEOUT_MS,
 * DSH_TEST_COMPLETION_ONLY=1: correlate the completed turn without a text marker
 * (business runners independently verify canonical effects).
 * DSH_TEST_PROVIDER + DSH_TEST_MODEL, DSH_TEST_REPORT (0600 JSON evidence).
 * Creates/sends via Connection HTTP RPC, observes the real /api/remote.mux WS.
 * Run only against the isolated acceptance host. The created session is preserved.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import WebSocket from "ws";

const env = process.env;
const timeoutMs = Number(env.DSH_TEST_TIMEOUT_MS || 180_000);
const deadline = AbortSignal.timeout(timeoutMs);
const marker = env.DSH_TEST_EXPECT || `LOCAL_DSH_${randomUUID()}`;
const prompt = env.DSH_TEST_PROMPT || `Reply with exactly this text: ${marker}`;
let baseUrl = env.DSH_BASE_URL;
let cookie = env.DSH_AUTH_COOKIE_FILE ? readFileSync(env.DSH_AUTH_COOKIE_FILE, "utf8").trim() : "";
if (!cookie) {
  assert.ok(env.DSH_LAUNCH_URL_FILE, "DSH_LAUNCH_URL_FILE or DSH_AUTH_COOKIE_FILE is required");
  const launchUrl = readFileSync(env.DSH_LAUNCH_URL_FILE, "utf8").trim();
  baseUrl = new URL(launchUrl).origin;
  const response = await fetch(launchUrl, { redirect: "manual", signal: deadline });
  assert.equal(response.status, 303, "DSH launch URL must exchange for an owner cookie");
  cookie = response.headers.get("set-cookie")?.split(";", 1)[0] || "";
  assert.ok(cookie, "DSH did not return an owner cookie");
  await response.arrayBuffer();
}
assert.ok(baseUrl, "DSH_BASE_URL is required with an existing cookie");
baseUrl = new URL(baseUrl).origin;
const rpc = async (endpoint, args, channel = "/api", signal = deadline) => {
  const rpcId = randomUUID();
  const response = await fetch(`${baseUrl}${channel}/${endpoint}`, {
    method: "POST", redirect: "error", signal,
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "client-request", rpcId, method: endpoint, payload: channel === "/api" ? { args } : args }),
  });
  assert.equal(response.status, 200, `${endpoint}: HTTP ${response.status}`);
  const envelope = await response.json();
  assert.equal(envelope.rpcId, rpcId, `${endpoint}: correlation mismatch`);
  if (!envelope.result?.ok) throw new Error(`${endpoint}: ${envelope.result?.error?.code}: ${envelope.result?.error?.message}`);
  return envelope.result.value;
};

let sessionId = env.DSH_SESSION_ID;
if (!sessionId) {
  assert.ok(env.DSH_TEST_CWD, "DSH_TEST_CWD is required for session creation");
  ({ sessionId } = await rpc("session/create", { request: { cwd: env.DSH_TEST_CWD } }));
}
if (env.DSH_TEST_PROVIDER || env.DSH_TEST_MODEL) {
  assert.ok(env.DSH_TEST_PROVIDER && env.DSH_TEST_MODEL, "Set both DSH_TEST_PROVIDER and DSH_TEST_MODEL");
  await rpc("session/selectModel", { request: { sessionId, provider: env.DSH_TEST_PROVIDER, model: env.DSH_TEST_MODEL } });
}

const requestId = randomUUID();
const streamId = randomUUID();
const events = [];
let initialCursor = -1;
let assistantChunks = 0;
let wake = () => {};
let streamError;
let readyResolve, readyReject;
const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
void ready.catch(() => {});
const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/api/remote.mux`, { headers: { cookie } });
const fail = error => { streamError = error; readyReject(error); wake(); };
socket.on("error", fail);
socket.on("close", () => fail(new Error("DSH observation stream closed before acceptance completed")));
socket.on("message", raw => {
  try {
    const frame = JSON.parse(raw.toString());
    if (frame.streamId !== streamId) return;
    if (frame.type === "error" || frame.type === "end") throw new Error(`session/follow ${frame.type}: ${JSON.stringify(frame.error || {})}`);
    if (frame.type !== "item") return;
    const value = frame.value;
    if (value.type === "snapshot") { initialCursor = value.cursor; readyResolve(); }
    if (value.type === "event") events.push(value.event);
    if (value.type === "assistant-stream" && value.frame?.type === "chunk") assistantChunks++;
    wake();
  } catch (error) { fail(error); }
});
const aborted = () => fail(new Error(`DSH turn acceptance timed out after ${timeoutMs} ms`));
deadline.addEventListener("abort", aborted, { once: true });
const report = { sessionId, requestId, marker, initialCursor, assistantChunks, events };
try {
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
    deadline.addEventListener("abort", () => reject(new Error("DSH WebSocket connect timed out")), { once: true });
  });
  socket.send(JSON.stringify({ type: "open", streamId, endpoint: "session/follow", payload: { args: {
    request: { address: { kind: "session", sessionId }, maxMessages: 10, assistantStream: true },
  } } }));
  await ready;
  report.initialCursor = initialCursor;
  const accepted = await rpc("session/prompt", { request: {
    requestId, sessionId, mode: "queue", content: [{ type: "text", text: prompt }],
  } });
  assert.equal(accepted.accepted, true);
  report.accepted = true;
  for (;;) {
    if (streamError) throw streamError;
    const user = events.find(event => event.type === "user/message" &&
      (event.data?.requestId === requestId || event.data?.source?.requestId === requestId ||
        event.data?.content?.some?.(part => part.type === "text" && part.text === prompt)));
    const end = user && events.find(event => event.seq > user.seq && event.type === "turn/end");
    if (end) {
      const answers = events.filter(event => event.type === "assistant/message" && event.seq > user.seq && event.seq < end.seq);
      const text = answers.flatMap(event => event.data?.message?.content || []).filter(part => part.type === "text").map(part => part.text).join("\n");
      report.assistantChunks = assistantChunks;
      report.userSeq = user.seq;
      report.endSeq = end.seq;
      report.answer = text;
      report.outcome = end.data.reason;
      assert.equal(user.data.source?.kind, "user", "public DSH prompt must retain the local user source");
      assert.equal(end.data.reason?.kind, "completed", `DSH turn did not complete: ${JSON.stringify(end.data)}`);
      if (env.DSH_TEST_COMPLETION_ONLY !== "1") assert.ok(text.includes(marker), "Expected marker absent from real assistant response");
      report.completionCriterion = env.DSH_TEST_COMPLETION_ONLY === "1" ? "correlated-completed-turn" : "correlated-completed-turn-and-marker";
      report.status = "passed";
      process.stdout.write(JSON.stringify({ sessionId, requestId, marker, assistantChunks, eventCount: events.length, outcome: report.outcome }) + "\n");
      break;
    }
    await new Promise(resolve => { wake = resolve; });
  }
} catch (error) {
  report.status = "failed";
  report.error = error instanceof Error ? error.message : String(error);
  if (report.accepted) {
    // A timed-out assertion must not leave an unobserved model turn mutating
    // the next case's fixtures. Cancel only this explicitly submitted session.
    try {
      report.cleanup = await rpc("session/cancel", { request: { sessionId } }, "/api", AbortSignal.timeout(10_000));
    } catch (cleanupError) {
      report.cleanupError = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
    }
  }
  throw error;
} finally {
  deadline.removeEventListener("abort", aborted);
  socket.close();
  if (env.DSH_TEST_REPORT) writeFileSync(env.DSH_TEST_REPORT, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
}
