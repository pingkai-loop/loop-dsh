import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ConfigStore, LocalTurnSyncClient, type DaemonReceipt } from "../src/index.js";

const receipt: DaemonReceipt = { schemaVersion: 1, desktopApiVersion: 2, instanceId: "test", pid: process.pid,
  baseUrl: "http://127.0.0.1:12345", controlToken: "test" };

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "loop-binding-updates-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  store.update(config => ({ ...config, binding: { serverUrl: "https://loop.example", workspaceId: "workspace",
    machineId: "machine", machineName: "Machine", agentId: "agent", agentName: "Agent", ownerMemberId: "owner", isSuperAgent: true } }));
  return store;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test("privacy changes persist once and discover the daemon once", async t => {
  const store = fixture(t);
  let writes = 0, discoveries = 0;
  const update = store.update.bind(store);
  store.update = fn => { writes++; return update(fn); };
  const client = new LocalTurnSyncClient({ configStore: store,
    resolveReceipt: () => { discoveries++; return receipt; },
    fetchImpl: async (_url, options) => Response.json({ binding: JSON.parse(String(options?.body)) }),
  });
  const options = { title: "Local session", cwd: "/unrelated" };
  const result = await client.setSessionSyncMode("local", "local_only", options);
  assert.equal(result?.syncMode, "local_only");
  assert.equal(result?.title, "Local session");
  assert.equal(result?.cwd, undefined, "privacy options do not extend the binding wire contract");
  assert.equal(store.read().sessionSyncModes.local, "local_only");
  assert.equal(writes, 1);
  assert.equal(discoveries, 1);
});

test("a delayed older change cannot overwrite a newer local privacy choice", async t => {
  const store = fixture(t);
  const discovery = deferred<DaemonReceipt>();
  const requests: Record<string, unknown>[] = [];
  let discoveries = 0;
  const client = new LocalTurnSyncClient({ configStore: store,
    resolveReceipt: () => ++discoveries === 1 ? discovery.promise : receipt,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(String(options?.body)); requests.push(body);
      return Response.json({ binding: body });
    },
  });
  const old = client.setSessionSyncMode("local", "synced");
  const oldResult = assert.rejects(old, /changed|superseded/i);
  const latest = client.setSessionSyncMode("local", "local_only");
  assert.equal(store.read().sessionSyncModes.local, "local_only", "local privacy takes effect before discovery returns");
  discovery.resolve(receipt);
  await Promise.all([oldResult, latest]);
  assert.equal(store.read().sessionSyncModes.local, "local_only");
  assert.deepEqual(requests.map(row => row.syncMode), ["local_only"]);
});

test("binding updates serialize one session, preserve other sessions and recover after failure", async t => {
  const store = fixture(t);
  const entered = deferred<void>(), response = deferred<Response>();
  const requests: Record<string, unknown>[] = [];
  const client = new LocalTurnSyncClient({ configStore: store, resolveReceipt: () => receipt,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(String(options?.body)); requests.push(body);
      if (requests.length === 1) { entered.resolve(); return response.promise; }
      return Response.json({ binding: body });
    },
  });
  const old = client.upsertBinding({ agentId: "agent", dshSessionId: "local", syncMode: "synced" });
  const failed = assert.rejects(old, /503/);
  await entered.promise;
  const latest = client.setSessionSyncMode("local", "local_only");
  await client.setSessionSyncMode("independent", "local_only");
  assert.equal(store.read().sessionSyncModes.local, "local_only");
  assert.deepEqual(requests.map(row => row.dshSessionId), ["local", "independent"]);
  response.resolve(new Response("temporarily unavailable", { status: 503 }));
  await Promise.all([failed, latest]);
  assert.deepEqual(requests.map(row => [row.dshSessionId, row.syncMode]),
    [["local", "synced"], ["independent", "local_only"], ["local", "local_only"]]);
});

test("connection changes during discovery reject stale binding writes", async t => {
  const store = fixture(t);
  const discovery = deferred<DaemonReceipt>();
  let writes = 0;
  const client = new LocalTurnSyncClient({ configStore: store, resolveReceipt: () => discovery.promise,
    fetchImpl: async () => { writes++; return Response.json({ binding: {} }); },
  });
  const pending = client.setSessionSyncMode("local", "local_only");
  const rejected = assert.rejects(pending, /connection changed/i);
  store.update(config => ({ ...config, enabled: false, connectionGeneration: "disconnected" }));
  discovery.resolve(receipt);
  await rejected;
  assert.equal(writes, 0);
  assert.equal(store.read().sessionSyncModes.local, "local_only");
});

test("offline privacy remains durable with the existing nullable and strict APIs", async t => {
  const store = fixture(t);
  const client = new LocalTurnSyncClient({ configStore: store, resolveReceipt: () => null });
  assert.equal(await client.setSessionSyncMode("local", "local_only"), null);
  await assert.rejects(client.upsertBinding({ agentId: "agent", dshSessionId: "strict", syncMode: "local_only" }), /not running/);
  assert.equal(new ConfigStore(store.stateDir).read().sessionSyncModes.local, "local_only");
  assert.equal(store.read().sessionSyncModes.strict, "local_only");
});
