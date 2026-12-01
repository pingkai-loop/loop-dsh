import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { RuntimeBridge } from "../src/runtime-bridge.js";
import { createMockHttpAttachmentRouter } from "./helpers/http-attachment-server.js";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  for (let n = 0; n < 100 && !check(); n++) await wait(5);
  assert.ok(check(), "expected bounded attachment lifecycle transition");
}

async function fixture(heartbeatDelay: (connection: number) => number | undefined) {
  const states: boolean[] = [];
  let closedSessions = 0;
  let modelTurns = 0;
  const router = createMockHttpAttachmentRouter({
    controlToken: "fixture",
    daemonInstanceId: (n) => `daemon-${n}`,
    heartbeatDelayMs: heartbeatDelay,
  });
  const server = createServer((req, res) => {
    void router.handle(req, res).then(handled => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const bridge = new RuntimeBridge({
    resolveReceipt: () => ({
      schemaVersion: 1,
      desktopApiVersion: 2,
      instanceId: "daemon",
      pid: process.pid,
      controlToken: "fixture",
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    }),
    hostAdapter: {
      async openSession() {},
      async runTurn() { modelTurns++; },
      async closeSession() { closedSessions++; },
    },
    heartbeatIntervalMs: 20,
    heartbeatTimeoutMs: 120,
    reconnectBaseDelayMs: 10,
    reconnectMaxDelayMs: 10,
    onStateChange: state => states.push(state.connected),
  });
  return {
    bridge,
    attachments: router.attachments,
    states,
    counts: () => ({ closedSessions, modelTurns }),
    close: async () => {
      await bridge.stop();
      router.closeAll();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test("idle and delayed consumers stay connected across wall-clock jumps with only one pending probe", async () => {
  const f = await fixture(() => 60);
  const now = Date.now;
  try {
    await f.bridge.start();
    Date.now = () => now() + 7 * 86400_000;
    await wait(170);
    Date.now = () => now() - 7 * 86400_000;
    await wait(170);
    assert.equal(f.bridge.isConnected, true);
    assert.equal(f.attachments.length, 1);
    assert.ok(f.attachments[0]!.heartbeats >= 3 && f.attachments[0]!.heartbeats <= 6, "slow responses cannot accumulate a probe on every tick");
    assert.deepEqual(f.states, [true]);
    assert.equal(f.counts().modelTurns, 0);
  } finally { Date.now = now; await f.close(); }
});

test("incoming business traffic cannot hide an uplink blackhole and recovery closes the old stream only once", async () => {
  const f = await fixture(n => n === 0 ? undefined : 0);
  let traffic: NodeJS.Timeout | undefined;
  try {
    await f.bridge.start();
    const att0 = f.attachments[0]!;
    const rpc = (id: number, method: string, params: object) => att0.sendFrame({
      type: "session.rpc", streamId: "stream", agentId: "agent", loopScopeKey: "scope",
      envelope: { jsonrpc: "2.0", id, method, params },
    });
    rpc(1, "initialize", { provider: "host-default", model: "host-default" });
    rpc(2, "session/open", { sessionId: "session", mode: "create" });
    await until(() => f.bridge.hasRuntimeSession("session"));
    traffic = setInterval(() => {
      if (!att0.closed) att0.sendFrame({ type: "session.eof", streamId: "unrelated" });
    }, 10);
    await until(() => f.attachments.length === 2 && f.bridge.currentDaemonInstanceId === "daemon-1");
    assert.equal(att0.heartbeats, 1);
    assert.deepEqual(f.states.slice(0, 3), [true, false, true]);
    assert.equal(f.counts().closedSessions, 1);
    assert.equal(f.counts().modelTurns, 0);
    assert.equal(f.bridge.hasRuntimeSession("session"), false);
  } finally { if (traffic) clearInterval(traffic); await f.close(); }
});

test("stopped and replaced attachment timers cannot close the replacement or schedule a later reconnect", async () => {
  const f = await fixture(n => n === 0 ? undefined : 0);
  try {
    await f.bridge.start();
    await wait(30);
    await f.bridge.connectOnce();
    await wait(170);
    assert.equal(f.bridge.currentDaemonInstanceId, "daemon-1");
    assert.equal(f.attachments.length, 2);
    await f.bridge.stop();
    await until(() => f.attachments.every(att => att.closed));
    const count = f.attachments.reduce((a, b) => a + b.heartbeats, 0);
    await wait(170);
    assert.equal(f.bridge.isConnected, false);
    assert.equal(f.attachments.length, 2);
    assert.equal(f.attachments.reduce((a, b) => a + b.heartbeats, 0), count);
  } finally { await f.close(); }
});
