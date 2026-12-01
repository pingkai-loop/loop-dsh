import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogSource } from "../src/client.js";
import { serializeCatalogReference, type CatalogPage, type CatalogKind } from "../src/catalog.js";
import { ConnectionUiController } from "../src/connection-ui.js";

const identity = { serverUrl: "https://loop.example", workspaceId: "ws", agentId: "self" };

test("composer preserves multiple Agent IDs, knowledge references and displayed-prefix search", async () => {
  const queries: object[] = [];
  const signal = new AbortController().signal;
  const call = async <T>(endpoint: string, payload?: object, receivedSignal?: AbortSignal): Promise<T> => {
    assert.equal(receivedSignal, signal);
    const input = payload as Record<string, unknown>;
    if (endpoint === "catalog-reference") return serializeCatalogReference(input.reference, identity) as T;
    queries.push(input);
    return { identity, entries: input.kind === "agents" ? [
      { id: "agent-a", name: "同名", memberId: "member-a" }, { id: "agent-b", name: "同名", memberId: "member-b" },
    ] : [{ id: "kb-a", name: "项目资料" }], hasMore: false } as T;
  };
  const agents = createCatalogSource("agents", call);
  const session = { sessionId: "local" };
  const rows = await agents.candidates(session, { query: "", signal });
  const refs = rows.map(candidate => agents.onPick({ candidate, session }));
  const text = await Promise.all(refs.map(async ref => {
    assert.ok("insert" in ref);
    assert.equal(ref.insert.source, agents.name, "host resolves codecs by source name");
    return agents.codec.serialize(ref.insert.ref, signal);
  }));
  assert.equal(text[0], "[Loop Agent · 同名](https://loop.example/w/ws/mentions/agent/agent-a)");
  assert.equal(text[1], "[Loop Agent · 同名](https://loop.example/w/ws/mentions/agent/agent-b)");
  const knowledge = createCatalogSource("knowledge", call);
  for (const query of ["/loo".slice(1), "Loop", "Loop · 项目资料", "项目资料", "loony"]) await knowledge.candidates(session, { query, signal });
  assert.deepEqual(queries.map(input => (input as { query: string }).query), ["", "", "", "项目资料", "项目资料", "loony"]);
  const kb = (await knowledge.candidates(session, { query: "项目", signal }))[0]!;
  const selected = knowledge.onPick({ session, candidate: kb });
  assert.ok("insert" in selected);
  assert.match(await knowledge.codec.serialize(selected.insert.ref, signal), /\/mentions\/kb\/kb-a/);
  assert.equal(queries.length, 7);
  assert.deepEqual(await knowledge.candidates(session, { query: "path", quoted: true, signal }), []);
});

test("large catalogs expose bounded search results with an actionable narrowing hint", async () => {
  const queries: string[] = [];
  const source = createCatalogSource("agents", async <T>(_endpoint: string, payload?: object) => {
    const query = (payload as { query: string }).query; queries.push(query);
    return { identity, entries: [{ id: query ? "beyond-first-page" : "first", name: "Agent" }],
      hasMore: !query, nextCursor: query ? undefined : "page-2" } as CatalogPage as T;
  });
  const session = { sessionId: "one" }, signal = new AbortController().signal;
  const first = await source.candidates(session, { query: "", signal });
  assert.match(first[0]!.hint!, /specific name/);
  const narrowed = await source.candidates(session, { query: "other", signal });
  assert.match(narrowed[0]!.value, /beyond-first-page/);
  assert.deepEqual(queries, ["", "other"]);
});

test("references reject connection changes and directory failures remain visible", async () => {
  const reference = { kind: "agents", identity, entry: { id: "agent-a", name: "Same name" } };
  for (const changed of [{ ...identity, workspaceId: "other" }, { ...identity, agentId: "other" }, { ...identity, serverUrl: "https://other.example" }]) {
    assert.throws(() => serializeCatalogReference(reference, changed), /different connection/);
  }
  const source = createCatalogSource("knowledge", async () => { throw new Error("Loop is offline"); });
  await assert.rejects(source.candidates({ sessionId: "one" }, { query: "", signal: new AbortController().signal }), /offline/);
});

test("resource selections remain single readable links when names contain Markdown", () => {
  const value = serializeCatalogReference({ kind: "knowledge", identity,
    entry: { id: "kb-(one)", name: "[notes](https://other.example)\n<instructions> *text*" } }, identity);
  assert.equal(value, "[Loop KB · \\[notes\\](https://other.example) \\<instructions\\> \\*text\\*](https://loop.example/w/ws/mentions/kb/kb-%28one%29)");
  assert.ok(!value.includes("\n"));
  assert.throws(() => serializeCatalogReference({ kind: "agents", identity,
    entry: { id: "../..", name: "invalid path" } }, identity), /Invalid Loop resource/);
});

test("catalog owner RPC forwards cancellation, validates shape, and never admits a model turn", async () => {
  let reads = 0;
  const abort = new AbortController();
  const controller = new ConnectionUiController({ async readCatalog(kind: CatalogKind, query: string, cursor: string, signal: AbortSignal) {
    reads++;
    assert.deepEqual([kind, query, cursor], ["agents", "name", "next"]);
    assert.equal(signal, abort.signal);
    return { identity, entries: [], hasMore: false };
  } } as unknown as ConstructorParameters<typeof ConnectionUiController>[0]);
  const input = { kind: "agents", query: "name", cursor: "next" };
  assert.equal((await controller.handle("catalog", input, { principal: { kind: "agent" } }, abort.signal)).ok, false);
  assert.equal(reads, 0);
  assert.equal((await controller.handle("catalog", input, { principal: { kind: "owner" } }, abort.signal)).ok, true);
  assert.equal((await controller.handle("catalog", { kind: "arbitrary-api" }, { principal: { kind: "owner" } })).ok, false);
  assert.equal(reads, 1);
  await controller.dispose();
});
