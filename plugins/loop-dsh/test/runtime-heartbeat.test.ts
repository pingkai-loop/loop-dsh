import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { RuntimeBridge } from "../src/runtime-bridge.js";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  for (let n = 0; n < 100 && !check(); n++) await wait(5);
  assert.ok(check(), "expected bounded socket lifecycle transition");
}
async function fixture(pongDelay: (connection: number) => number | undefined) {
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const sockets: WebSocket[] = [];
  const pings: number[] = [];
  const states: boolean[] = [];
  const timers = new Set<NodeJS.Timeout>();
  let closedSessions = 0;
  let modelTurns = 0;
  wss.on("connection", socket => {
    const n = sockets.push(socket) - 1;
    pings[n] = 0;
    socket.on("message", raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "host.hello") socket.send(JSON.stringify({ type: "host.welcome", protocolVersion: 1, daemonInstanceId: `daemon-${n}` }));
      if (frame.type === "ping") {
        pings[n]!++;
        const delay = pongDelay(n);
        if (delay !== undefined) {
          const timer = setTimeout(() => { timers.delete(timer); if (socket.readyState === 1) socket.send(JSON.stringify({ type: "pong" })); }, delay);
          timers.add(timer);
        }
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const bridge = new RuntimeBridge({
    resolveReceipt: () => ({ schemaVersion: 1, desktopApiVersion: 2, instanceId: "daemon", pid: process.pid, controlToken: "fixture", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    hostAdapter: { async openSession() {}, async runTurn() { modelTurns++; }, async closeSession() { closedSessions++; } },
    heartbeatIntervalMs: 20, heartbeatTimeoutMs: 120, reconnectBaseDelayMs: 10, reconnectMaxDelayMs: 10,
    onStateChange: state => states.push(state.connected),
  });
  return { bridge, sockets, pings, states, counts: () => ({ closedSessions, modelTurns }), close: async () => {
    await bridge.stop(); for (const timer of timers) clearTimeout(timer); for (const socket of sockets) socket.terminate();
    wss.close(); await new Promise<void>(resolve => server.close(() => resolve()));
  } };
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
    assert.equal(f.sockets.length, 1);
    assert.ok(f.pings[0]! >= 3 && f.pings[0]! <= 6, "slow responses cannot accumulate a probe on every tick");
    assert.deepEqual(f.states, [true]);
    assert.equal(f.counts().modelTurns, 0);
  } finally { Date.now = now; await f.close(); }
});

test("incoming business traffic cannot hide an uplink blackhole and recovery closes the old stream only once", async () => {
  const f = await fixture(n => n === 0 ? undefined : 0);
  let traffic: NodeJS.Timeout | undefined;
  try {
    await f.bridge.start();
    const socket = f.sockets[0]!;
    const rpc = (id: number, method: string, params: object) => socket.send(JSON.stringify({ type: "session.rpc", streamId: "stream", agentId: "agent", loopScopeKey: "scope", envelope: { jsonrpc: "2.0", id, method, params } }));
    rpc(1, "initialize", { provider: "host-default", model: "host-default" });
    rpc(2, "session/open", { sessionId: "session", mode: "create" });
    await until(() => f.bridge.hasRuntimeSession("session"));
    traffic = setInterval(() => { if (socket.readyState === 1) socket.send(JSON.stringify({ type: "session.eof", streamId: "unrelated" })); }, 10);
    await until(() => f.sockets.length === 2 && f.bridge.currentDaemonInstanceId === "daemon-1");
    assert.equal(f.pings[0], 1);
    assert.deepEqual(f.states.slice(0, 3), [true, false, true]);
    assert.equal(f.counts().closedSessions, 1);
    assert.equal(f.counts().modelTurns, 0);
    assert.equal(f.bridge.hasRuntimeSession("session"), false);
  } finally { if (traffic) clearInterval(traffic); await f.close(); }
});

test("stopped and replaced socket timers cannot close the replacement or schedule a later reconnect", async () => {
  const f = await fixture(n => n === 0 ? undefined : 0);
  try {
    await f.bridge.start();
    await wait(30);
    await f.bridge.connectOnce();
    await wait(170);
    assert.equal(f.bridge.currentDaemonInstanceId, "daemon-1");
    assert.equal(f.sockets.length, 2);
    await f.bridge.stop();
    // A frame already written before stop may still reach the peer. Once
    // both close handshakes finish, no old timer may produce another frame.
    await until(() => f.sockets.every(socket => socket.readyState === 3));
    const count = f.pings.reduce((a, b) => a + b, 0);
    await wait(170);
    assert.equal(f.bridge.isConnected, false);
    assert.equal(f.sockets.length, 2);
    assert.equal(f.pings.reduce((a, b) => a + b, 0), count);
  } finally { await f.close(); }
});
