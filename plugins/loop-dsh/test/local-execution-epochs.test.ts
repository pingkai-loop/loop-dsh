import assert from "node:assert/strict";
import test from "node:test";
import { createLocalExecutionEpoch, type ExecutionTurnChange } from "../src/local-execution-epochs.js";
import type { DshAgentHandle, DshSessionEvent } from "../src/runtime-bridge.js";

function fixture(id = "root", parent?: string) {
  const listeners = new Map<string, Set<(...args: any[]) => any>>();
  const events: DshSessionEvent[] = [];
  const agent = { status: "running", session: { id, header: parent ? { origin: "subagent", parentSession: parent } : {}, snapshotEvents: () => [...events] },
    ctx: { on(name: string, listener: (...args: any[]) => any) {
      const set = listeners.get(name) ?? new Set(); listeners.set(name, set); set.add(listener); return () => set.delete(listener);
    } } } as unknown as DshAgentHandle;
  return { agent, events,
    emit(type: string, data: Record<string, unknown>) { const e = { type, data }; events.push(e); for (const listener of listeners.get("session/event") ?? []) listener(agent.session, e); },
    async step(turn: number, signal = new AbortController().signal) {
      let invoked = false;
      for (const listener of listeners.get("agent/pre-step") ?? []) await listener({ agent, turn, signal }, async () => { invoked = true; return { kind: "enter" }; });
      return invoked;
    },
    listenerCount: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
  };
}

test("each local/private turn awaits its epoch and sends only lifecycle metadata", async () => {
  const f = fixture(); const calls: ExecutionTurnChange[] = [];
  let release!: () => void; const ready = new Promise<void>(r => { release = r; });
  const scope = createLocalExecutionEpoch(f.agent, async change => { calls.push(change); if (change.phase === "start") { await ready; return { executionId: `epoch-${change.turnId}` }; } return {}; });
  f.emit("turn/start", { turn: 1 });
  let finished = false; const step = f.step(1).then(() => { finished = true; });
  await Promise.resolve(); assert.equal(finished, false); release(); await step;
  assert.equal(await scope.current(), "epoch-1"); await f.step(1); assert.equal(calls.length, 3);
  f.emit("user/message", { content: "private local_only content" });
  f.emit("turn/end", { turn: 1, reason: { kind: "aborted" } });
  assert.equal(await scope.current(), undefined); await f.step(1);
  assert.deepEqual(calls, [...Array.from({ length: 3 }, () => ({ dshSessionId: "root", turnId: "1", phase: "start" })), { dshSessionId: "root", turnId: "1", phase: "end", executionId: "epoch-1" }]);
  f.emit("turn/start", { turn: 2 }); await f.step(2); assert.equal(await scope.current(), "epoch-2");
  f.emit("turn/end", { turn: 1 }); assert.equal(await scope.current(), "epoch-2");
  await scope.dispose(); assert.equal(f.listenerCount(), 0); assert.equal(calls.at(-1)?.executionId, "epoch-2");
});

test("cancel or detach during start cleans the late acknowledged epoch without lending it to the next turn", async () => {
  const f = fixture(); const calls: ExecutionTurnChange[] = []; let release!: (v: { executionId: string }) => void;
  const scope = createLocalExecutionEpoch(f.agent, async change => { calls.push(change); return change.phase === "start" ? new Promise(r => { release = r; }) : {}; });
  f.emit("turn/start", { turn: 7 }); const step = f.step(7); await Promise.resolve();
  f.emit("turn/end", { turn: 7, reason: { kind: "aborted" } });
  release({ executionId: "late" }); await step; assert.equal(await scope.current(), undefined);
  assert.deepEqual(calls.at(-1), { dshSessionId: "root", turnId: "7", phase: "end", executionId: "late" });
  await scope.dispose();
});

test("parent and nested child keep independent epochs while only inheriting their explicit parent identity", async () => {
  const calls: ExecutionTurnChange[] = [];
  const update = async (change: ExecutionTurnChange) => { calls.push(change); return { executionId: `${change.dshSessionId}-${change.turnId}` }; };
  const parent = fixture("parent"), child = fixture("child", "parent"), grand = fixture("grand", "child");
  const scopes = [parent, child, grand].map(f => createLocalExecutionEpoch(f.agent, update));
  await Promise.all([parent.step(3), child.step(1), grand.step(1)]);
  assert.deepEqual(await Promise.all(scopes.map(s => s.current())), ["parent-3", "child-1", "grand-1"]);
  child.emit("turn/end", { turn: 1 }); assert.equal(await scopes[0]!.current(), "parent-3"); assert.equal(await scopes[2]!.current(), "grand-1");
  assert.deepEqual(calls.filter(c => c.phase === "start").slice(0, 3).map(c => c.parentDshSessionId), [undefined, "parent", "child"]);
  await Promise.all(scopes.map(s => s.dispose()));
});

test("reconnect reconstructs only a still-running turn and failures leave ordinary chat usable", async () => {
  const f = fixture(); f.emit("turn/start", { turn: 4 }); let count = 0;
  const scope = createLocalExecutionEpoch(f.agent, async () => { if (++count === 1) throw new Error("daemon offline"); return { executionId: "reconnected" }; });
  assert.equal(await f.step(4), true); assert.equal(await scope.current(), "reconnected");
  await scope.dispose(); f.emit("turn/end", { turn: 4 });
  const reopened = createLocalExecutionEpoch(f.agent, async () => { throw new Error("must not run"); });
  assert.equal(await reopened.current(), undefined); await reopened.dispose();
});

test("long live turns renew metadata every 30 seconds and cancellation stops all heartbeat work", async () => {
  const f = fixture(); let now = 0; const scheduled = new Set<{ at: number; callback: () => void }>();
  const changes: ExecutionTurnChange[] = [];
  const scope = createLocalExecutionEpoch(f.agent, async change => { changes.push(change); return { executionId: "same-live-epoch" }; }, {
    schedule(callback, delayMs) { assert.equal(delayMs, 30_000); const job = { at: now + delayMs, callback }; scheduled.add(job); return () => { scheduled.delete(job); }; },
  });
  const advance = async () => { now += 30_000; for (const job of [...scheduled]) if (job.at <= now) { scheduled.delete(job); job.callback(); } for (let n = 0; n < 6; n++) await Promise.resolve(); };
  assert.equal(scheduled.size, 0, "idle session never sends lifecycle traffic");
  const abort = new AbortController(); f.emit("turn/start", { turn: 1 }); await f.step(1, abort.signal);
  for (let n = 0; n < 6; n++) await advance();
  assert.equal(changes.filter(c => c.phase === "start").length, 7);
  assert.equal(await scope.current(), "same-live-epoch");
  abort.abort(); assert.equal(scheduled.size, 0); assert.equal(await scope.current(), undefined);
  const count = changes.length; await advance(); await advance(); assert.equal(changes.length, count);
  assert.deepEqual(changes.at(-1), { dshSessionId: "root", turnId: "1", phase: "end", executionId: "same-live-epoch" });
  f.emit("turn/start", { turn: 2 }); await f.step(2); assert.equal(scheduled.size, 1); await scope.dispose(); assert.equal(scheduled.size, 0);
});
