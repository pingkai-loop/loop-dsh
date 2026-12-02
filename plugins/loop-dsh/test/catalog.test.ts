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
  assert.equal((await knowledge.candidates(session, { query: "/loo".slice(1), signal }))[0]?.name, "Loop · 项目资料");
  const warmQueriesAfterFallback = queries.length;
  assert.equal((await knowledge.candidates(session, { query: "Loop", signal }))[0]?.name, "Loop · 项目资料");
  assert.equal((await knowledge.candidates(session, { query: "Loop · 项目资料", signal }))[0]?.name, "Loop · 项目资料");
  assert.equal((await knowledge.candidates(session, { query: "项目资料", signal }))[0]?.name, "Loop · 项目资料");
  assert.deepEqual(await knowledge.candidates(session, { query: "loony", signal }), []);
  const kb = (await knowledge.candidates(session, { query: "项目", signal }))[0]!;
  const selected = knowledge.onPick({ session, candidate: kb });
  assert.ok("insert" in selected);
  assert.match(await knowledge.codec.serialize(selected.insert.ref, signal), /\/mentions\/kb\/kb-a/);
  assert.equal(queries.length, warmQueriesAfterFallback, "warm complete catalog filters subsequent keystrokes locally without extra RPCs");
  assert.deepEqual(await knowledge.candidates(session, { query: "path", quoted: true, signal }), []);
  agents.dispose();
  knowledge.dispose();
});

test("catalog filtering prioritizes real Loop* names, supports spaceless/acronym queries, and drops server description noise", async () => {
  const signal = new AbortController().signal;
  const session = { sessionId: "s1" };
  const kbPages: Record<string, CatalogPage> = {
    "": {
      identity,
      entries: [
        { id: "kb-video", name: "产品视频" },
        { id: "kb-tims", name: "TiMS代码仓" },
        { id: "kb-loop-mat", name: "loop 材料" },
        { id: "kb-loop-test", name: "Loop KB test" },
      ],
      hasMore: true,
      nextCursor: "100",
    },
    "100": {
      identity,
      entries: [{ id: "kb-loop-daily", name: "Loop Daily Progress" }],
      hasMore: false,
    },
  };
  let kbRpcCalls = 0;
  const kbSource = createCatalogSource("knowledge", async <T>(_endpoint: string, payload?: object) => {
    kbRpcCalls++;
    const cursor = (payload as { cursor?: string }).cursor ?? "";
    return (kbPages[cursor] ?? { identity, entries: [], hasMore: false }) as T;
  });
  kbSource.warm?.(session);
  // Wait for background warm to drain both pages.
  for (let i = 0; i < 20 && kbRpcCalls < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(kbRpcCalls, 2);

  // `/loop` must filter to actual Loop* KBs rather than dumping `产品视频` / `TiMS代码仓`.
  const loopKbs = await kbSource.candidates(session, { query: "loop", signal });
  assert.deepEqual(loopKbs.map(item => item.name), [
    "Loop · loop 材料",
    "Loop · Loop KB test",
    "Loop · Loop Daily Progress",
  ]);
  // Spaceless mixed-script & ASCII queries (`/loop材料`, `/kbtest`) and word-start acronyms (`/lkt`, `/ldp`) match locally.
  assert.deepEqual((await kbSource.candidates(session, { query: "loop材料", signal })).map(x => x.name), ["Loop · loop 材料"]);
  assert.deepEqual((await kbSource.candidates(session, { query: "kbtest", signal })).map(x => x.name), ["Loop · Loop KB test"]);
  assert.deepEqual((await kbSource.candidates(session, { query: "lkt", signal })).map(x => x.name), ["Loop · Loop KB test"]);
  assert.deepEqual((await kbSource.candidates(session, { query: "ldp", signal })).map(x => x.name), ["Loop · Loop Daily Progress"]);
  assert.equal(kbRpcCalls, 2, "all `/` keystrokes after warm run in memory with zero network calls");
  kbSource.dispose();

  // Large truncated agent catalog: strip description/creator noise, paginate noisy server queries, and split camelCase fallbacks.
  const agentQueries: Array<{ query: string; cursor?: string }> = [];
  const agentSource = createCatalogSource("agents", async <T>(_endpoint: string, payload?: object) => {
    const input = payload as { query: string; cursor?: string };
    agentQueries.push({ query: input.query, cursor: input.cursor });
    if (input.query === "") {
      return { identity, entries: [{ id: "agt-cloud", name: "Cloud_Region_SA" }], hasMore: true, nextCursor: "100" } as T;
    }
    if (input.query === "dsh") {
      return {
        identity,
        entries: [
          { id: "agt-cmd", name: "Commander_Agent", description: " collaborates with dsh runtime" },
          { id: "agt-dsh", name: "DSH Assistant", description: "Super agent" },
          { id: "agt-l7", name: "loop-7", description: "dsh helper" },
        ],
        hasMore: false,
      } as T;
    }
    if (input.query === "test" && !input.cursor) {
      return {
        identity,
        entries: [
          { id: "agt-noise-1", name: "alphact-researcher", description: "runs unit test suites" },
          { id: "agt-noise-2", name: "alphact-senior", description: "writes test plans" },
          { id: "agt-xiang", name: "assistant_xiang_test", description: "helper" },
        ],
        hasMore: true,
        nextCursor: "100",
      } as T;
    }
    if (input.query === "test" && input.cursor === "100") {
      return {
        identity,
        entries: [
          { id: "agt-prefix", name: "test-runner", description: "runner" },
          { id: "agt-review", name: "代码评审智能体-test", description: "reviewer" },
        ],
        hasMore: false,
      } as T;
    }
    if (input.query === "DSHAssistant") {
      return { identity, entries: [], hasMore: false } as T;
    }
    if (input.query === "Assistant") {
      return { identity, entries: [{ id: "agt-dsh", name: "DSH Assistant" }], hasMore: false } as T;
    }
    return { identity, entries: [], hasMore: false } as T;
  });

  await agentSource.candidates(session, { query: "", signal });
  // `@dsh` ranks `DSH Assistant` #1 and drops `Commander_Agent` / `loop-7` description noise.
  assert.deepEqual((await agentSource.candidates(session, { query: "dsh", signal })).map(x => x.name), ["Loop · DSH Assistant"]);
  // `@test` drains page 2, drops `alphact-*` description noise, and ranks prefix `test-runner` ahead of suffix matches.
  assert.deepEqual((await agentSource.candidates(session, { query: "test", signal })).map(x => x.name), [
    "Loop · test-runner",
    "Loop · 代码评审智能体-test",
    "Loop · assistant_xiang_test",
  ]);
  // `@DSHAssistant` splits camelCase to query `"Assistant"` on backend and matches `"DSH Assistant"` via compact exact match.
  assert.deepEqual((await agentSource.candidates(session, { query: "DSHAssistant", signal })).map(x => x.name), ["Loop · DSH Assistant"]);
  agentSource.dispose();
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
