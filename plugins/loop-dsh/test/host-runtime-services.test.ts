import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { configureHostSessionServices } from "../src/host-runtime-services.js";
import type { DshAgentHandle, SessionOpenRequest } from "../src/runtime-bridge.js";

const loadMcpPlugin = async () => ({ name: "explicit-test-mcp-peer" });

function fixture() {
  const prompts = new Map<string, unknown>();
  const providers = new Map<string, Record<string, unknown>>();
  const tools = new Map<string, any>();
  const listeners = new Map<string, (...args: any[]) => any>();
  const agents = new Map<string, DshAgentHandle>();
  const plugins: Array<{ config: any; disposed: boolean }> = [];
  let selection: Record<string, unknown> = { provider: "host-provider", model: "host-model" };
  const services: Record<string, unknown> = {
    systemPrompt: { section(spec: { name: string }) { prompts.set(spec.name, spec); return () => { prompts.delete(spec.name); }; } },
    piAiProviders: { register(name: string, spec: Record<string, unknown>) { providers.set(name, spec); return () => { providers.delete(name); }; } },
    tools: { register(spec: any) { tools.set(spec.name, spec); return () => { tools.delete(spec.name); }; } },
    agents: { get(id: string) { return agents.get(id); } },
  };
  const ctx = {
    get(name: string) { return services[name]; },
    // Optional Cordis services must be obtained through get(), not an undeclared injected property.
    get agents(): never { throw new Error("agents was not injected into this plugin context"); },
    on(name: string, listener: (...args: any[]) => any) { listeners.set(name, listener); return () => { listeners.delete(name); }; },
    async plugin(_plugin: unknown, config: unknown) {
      const record = { config, disposed: false };
      plugins.push(record);
      return { async dispose() { record.disposed = true; } };
    },
  };
  const agent = {
    session: { id: "session-a", header: {} }, ctx,
    model: { current() { return { ...selection }; }, select(value: Record<string, unknown>) { selection = { ...value }; } },
  } as unknown as DshAgentHandle;
  agents.set(agent.session.id, agent);
  const request: SessionOpenRequest = {
    sessionId: agent.session.id, mode: "create", agentId: "loop-agent", loopScopeKey: "scope-a",
    baseInstructions: "Loop base instructions", developerInstructions: "Workspace instructions",
    provider: "deepseek", model: "deepseek-v4-pro", reasoningEffort: "high",
    loopEnv: {
      LOOP_DSH_MCP_URL: "http://127.0.0.1:12345/mcp", LOOP_DSH_MCP_TOKEN: "session-mcp-secret",
      LOOP_DSH_MODEL_BASE_URL: "http://127.0.0.1:12346/v1", LOOP_DSH_MODEL_API_KEY: "session-model-secret",
      LOOP_DSH_MODEL_WIRE_API: "openai", LOOP_DSH_MODEL_ID: "loop/deepseek-v4-pro",
      LOOP_EXEC_BASE_URL: "http://127.0.0.1:12347", LOOP_EXEC_TOKEN_FILE: "/private/session-a-token",
    },
  };
  return { agent, request, prompts, providers, tools, listeners, agents, services, plugins };
}

test("session services bind model credentials only to the owning session and descendants", async () => {
  const f = fixture();
  const originalEnv = process.env.LOOP_DSH_MODEL_API_KEY;
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const selected = f.agent.model!.current!() as Record<string, unknown>;
    const provider = String(selected.provider);
    assert.match(provider, /^loop-/);
    assert.equal(selected.model, "loop/deepseek-v4-pro");
    assert.equal(selected.reasoningEffort, "high");
    assert.equal(JSON.stringify([...f.providers.values()]).includes("session-model-secret"), false);
    assert.equal(process.env.LOOP_DSH_MODEL_API_KEY, originalEnv);
    assert.equal(f.plugins[0].config.headers.Authorization, "Bearer session-mcp-secret");
    assert.equal(f.plugins[0].config.headers["X-Loop-Host-Session-ID"], "session-a");
    assert.equal(f.plugins[0].config.failOnStartupError, true);
    assert.equal(f.plugins[0].config.toolLoading, "on-demand");
    const headersHook = f.listeners.get("llm-pi-ai/request-headers")!;
    const invoke = (sessionId: string, baseURL = f.request.loopEnv.LOOP_DSH_MODEL_BASE_URL, route = provider) => {
      const headers = new Headers();
      return headersHook({ provider: route, sessionId, baseURL }, headers, () => headers) as Headers;
    };
    assert.equal(invoke("session-a").get("Authorization"), "Bearer session-model-secret");
    f.agents.set("child", { session: { id: "child", header: { parentSession: "session-a" } } } as DshAgentHandle);
    assert.equal(invoke("child").get("Authorization"), "Bearer session-model-secret");
    assert.throws(() => invoke("unrelated-session"), /different session/);
    assert.throws(() => invoke("session-a", "https://other.example"), /endpoint changed/);
    assert.equal(invoke("unrelated-session", "https://other.example", "host-provider").get("Authorization"), null);
    f.agents.set("cycle-a", { session: { id: "cycle-a", header: { parentSession: "cycle-b" } } } as DshAgentHandle);
    f.agents.set("cycle-b", { session: { id: "cycle-b", header: { parentSession: "cycle-a" } } } as DshAgentHandle);
    assert.throws(() => invoke("cycle-a"), /different session/);
    await Promise.all([release(), release()]);
    assert.deepEqual(f.agent.model!.current!(), { provider: "host-provider", model: "host-model" });
    assert.equal(f.prompts.size + f.providers.size + f.tools.size + f.listeners.size, 0);
    assert.equal(f.plugins[0].disposed, true);
    assert.throws(() => invoke("session-a"), /detached/);
  } finally { await release(); }
});

test("default context exposes discovery while detailed guidance is requested per capability", async () => {
  const f = fixture();
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const prompt = f.prompts.get("loop-tool-interface") as { text: string };
    assert.ok(prompt.text.length < 700);
    assert.equal(prompt.text.includes("follow_replies"), false);
    assert.equal(prompt.text.includes("notification_get"), false);
    const guide = f.tools.get("loop_guide");
    const delivery = await guide.execute({ topic: "delivery" });
    assert.match(delivery.text, /follow_replies/);
    assert.match(delivery.text, /current turn finishes/);
    const discovery = await guide.execute({ topic: "discovery" });
    assert.match(discovery.text, /--input-schema/);
    assert.doesNotMatch(discovery.text, /notification_get/);
    const resources = await guide.execute({ topic: "resources" });
    assert.match(resources.text, /\/mentions\/doc\/<docId>/);
    assert.match(resources.text, /do not notify participants/);
    assert.equal(f.tools.has("loop_exec"), true);
    await assert.rejects(guide.execute({ topic: "all" }), /Choose one/);
    await release();
    await assert.rejects(guide.execute({ topic: "delivery" }), /detached/);
  } finally { await release(); }
});

test("anthropic binding uses x-api-key and cleanup preserves a later user model choice", async () => {
  const f = fixture();
  f.request.loopEnv.LOOP_DSH_MODEL_WIRE_API = "anthropic";
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const selected = f.agent.model!.current!() as Record<string, unknown>;
    const headers = new Headers();
    f.listeners.get("llm-pi-ai/request-headers")!({ provider: selected.provider, sessionId: "session-a", baseURL: f.request.loopEnv.LOOP_DSH_MODEL_BASE_URL }, headers, () => headers);
    assert.equal(headers.get("x-api-key"), "session-model-secret");
    assert.equal(headers.get("Authorization"), null);
    f.agent.model!.select({ provider: "another-host-provider", model: "user-choice" });
  } finally { await release(); }
  assert.deepEqual(f.agent.model!.current!(), { provider: "another-host-provider", model: "user-choice" });
});

test("partial session setup rolls back prompts and MCP without accepting missing tools", async () => {
  for (const failure of ["missing-mcp", "remote-mcp", "invalid-args", "unsupported-model"] as const) {
    const f = fixture();
    if (failure === "missing-mcp") delete f.request.loopEnv.LOOP_DSH_MCP_URL;
    if (failure === "remote-mcp") f.request.loopEnv.LOOP_DSH_MCP_URL = "https://not-local.example/mcp";
    if (failure === "invalid-args") {
      delete f.request.loopEnv.LOOP_DSH_MCP_URL;
      f.request.loopEnv.LOOP_DSH_MCP_COMMAND = "loop";
      f.request.loopEnv.LOOP_DSH_MCP_ARGS = '{"not":"an array"}';
    }
    if (failure === "unsupported-model") f.request.loopEnv.LOOP_DSH_MODEL_WIRE_API = "unsupported";
    await assert.rejects(configureHostSessionServices(f.agent, f.request, { loadMcpPlugin }));
    assert.equal(f.prompts.size + f.providers.size + f.tools.size + f.listeners.size, 0, failure);
    assert.equal(f.plugins.every(plugin => plugin.disposed), true, failure);
  }
});

test("stdio MCP accepts the daemon's null empty args and receives only session exec credentials", async () => {
  const f = fixture();
  delete f.request.loopEnv.LOOP_DSH_MCP_URL;
  f.request.loopEnv.LOOP_DSH_MCP_COMMAND = "loop-mcp";
  f.request.loopEnv.LOOP_DSH_MCP_ARGS = "null";
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const config = f.plugins[0].config;
    assert.equal(config.transport, "stdio");
    assert.deepEqual(config.args, []);
    assert.equal(config.env.LOOP_EXEC_TOKEN_FILE, "/private/session-a-token");
    assert.equal(config.env.LOOP_DSH_MODEL_API_KEY, undefined);
    assert.equal(config.env.LOOP_DSH_MCP_TOKEN, undefined);
  } finally { await release(); }
});

test("loop_exec runs literal argv with isolated credentials and keeps nonzero exit status", async () => {
  const f = fixture();
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-exec-contract-"));
  const prior = process.env.OPENAI_API_KEY;
  const priorLoop = process.env.LOOP_EXEC_PARENT_SECRET;
  process.env.OPENAI_API_KEY = "ambient-provider-secret";
  process.env.LOOP_EXEC_PARENT_SECRET = "ambient-loop-secret";
  f.request.workDir = root;
  f.request.loopBinaryPath = process.execPath;
  writeFileSync(join(root, "exec"), 'console.log(JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() })); if (process.argv[2] === "fail") { console.error("expected failure"); process.exitCode = 7; }');
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const tool = f.tools.get("loop_exec");
    const argv = ["workspace", "list", '{"kind":"agents"}', "$(not-a-command)", "two words", "; touch nope"];
    // Later mutation of the caller's request must not change this session's capability.
    f.request.loopEnv.LOOP_EXEC_TOKEN_FILE = "/wrong/session-token";
    const result = await tool.execute({ argv }, { signal: new AbortController().signal });
    assert.equal(result.exitCode, 0);
    const observed = JSON.parse(result.stdout);
    assert.deepEqual(observed.argv, argv);
    assert.equal(observed.cwd, realpathSync(root));
    assert.equal(observed.env.LOOP_EXEC_TOKEN_FILE, "/private/session-a-token");
    assert.equal(observed.env.OPENAI_API_KEY, undefined);
    assert.equal(observed.env.LOOP_EXEC_PARENT_SECRET, undefined);
    assert.equal(observed.env.LOOP_DSH_MODEL_API_KEY, undefined);
    assert.equal(observed.env.LOOP_DSH_MCP_TOKEN, undefined);
    assert.equal(existsSync(join(root, "nope")), false);
    const input = { kind: "humans", query: '中文 "quoted" $(not-a-command)', nested: { members: [{ userId: "user-1" }] } };
    const structured = await tool.execute({ argv: ["workspace", "list"], input }, { signal: new AbortController().signal });
    assert.equal(structured.exitCode, 0);
    assert.deepEqual(JSON.parse(structured.stdout).argv, ["workspace", "list", JSON.stringify(input)]);
    assert.deepEqual(argv, observed.argv, "request serialization must not mutate argv");
    await assert.rejects(tool.execute({ argv: ["workspace", "list", "{}"], input }, { signal: new AbortController().signal }), /only the command group/);
    await assert.rejects(tool.execute({ argv: ["workspace", "list"], input: [] }, { signal: new AbortController().signal }), /JSON request object/);
    const failed = await tool.execute({ argv: ["fail"] }, { signal: new AbortController().signal });
    assert.equal(failed.exitCode, 7);
    assert.match(failed.stderr, /expected failure/);
    const future = await tool.execute({ argv: ["future-capability", "execute"], input }, { signal: new AbortController().signal });
    assert.equal(future.exitCode, 0, "a prior rejection must not disable unrelated native actions");
    assert.deepEqual(JSON.parse(future.stdout).argv, ["future-capability", "execute", JSON.stringify(input)], "the plugin must forward an unknown action and opaque request without a business allowlist");
    await assert.rejects(tool.execute({ argv: ["nul\0arg"] }, { signal: new AbortController().signal }), /literal string/);
    await release();
    await assert.rejects(tool.execute({ argv: [] }, { signal: new AbortController().signal }), /detached/);
  } finally {
    await release();
    if (prior === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prior;
    if (priorLoop === undefined) delete process.env.LOOP_EXEC_PARENT_SECRET; else process.env.LOOP_EXEC_PARENT_SECRET = priorLoop;
    rmSync(root, { recursive: true, force: true });
  }
});

test("detaching session services cancels an in-flight loop_exec process", async () => {
  const f = fixture();
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-exec-cancel-"));
  f.request.workDir = root;
  f.request.loopBinaryPath = process.execPath;
  writeFileSync(join(root, "exec"), 'require("node:fs").writeFileSync("started", String(process.pid)); setInterval(() => {}, 1000);');
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const pending = f.tools.get("loop_exec").execute({ argv: [] }, { signal: new AbortController().signal });
    const rejected = assert.rejects(pending, /detached/);
    const deadline = Date.now() + 3_000;
    while (!existsSync(join(root, "started"))) {
      assert.ok(Date.now() < deadline, "child process did not start");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await release();
    await rejected;
  } finally { await release(); rmSync(root, { recursive: true, force: true }); }
});

test("loop_exec carries only its current turn epoch and never reuses a stale or ambient identity", async () => {
  const f = fixture();
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-exec-epoch-"));
  f.request.workDir = root; f.request.loopBinaryPath = process.execPath;
  f.request.loopEnv.LOOP_EXEC_EXECUTION_ID = "stale-launch-epoch";
  writeFileSync(join(root, "exec"), 'console.log(JSON.stringify({ epoch: process.env.LOOP_EXEC_EXECUTION_ID ?? null }));');
  let available = true; const changes: Array<{ phase: string; turnId: string; executionId?: string }> = [];
  f.request.updateExecutionTurn = async change => {
    changes.push(change);
    if (!available) throw new Error("daemon offline");
    return change.phase === "start" ? { executionId: `own-${change.turnId}` } : {};
  };
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  const execute = async () => JSON.parse((await f.tools.get("loop_exec").execute({ argv: [] }, { signal: new AbortController().signal })).stdout).epoch;
  const event = (type: string, turn: number) => f.listeners.get("session/event")!(f.agent.session, { type, data: { turn } });
  try {
    assert.equal(await execute(), null);
    event("turn/start", 1);
    await f.listeners.get("agent/pre-step")!({ agent: f.agent, turn: 1, signal: new AbortController().signal }, async () => ({ kind: "enter" }));
    assert.equal(await execute(), "own-1");
    available = false; assert.equal(await execute(), null, "failed renewal cannot borrow the previous epoch");
    available = true; event("turn/end", 1); assert.equal(await execute(), null);
    event("turn/start", 2); assert.equal(await execute(), "own-2");
    assert.equal(process.env.LOOP_EXEC_EXECUTION_ID, undefined);
    await release(); assert.ok(changes.some(c => c.phase === "end" && c.executionId === "own-2"));
  } finally { await release(); rmSync(root, { recursive: true, force: true }); }
});

test("loop_exec output is accepted by the installed DSH public JSON Schema validator", {
  skip: !process.env.DSH_TOOLS_MODULE && "Set DSH_TOOLS_MODULE to the installed @deepseek-ai/dsh-tools/lib/index.js for host compatibility validation",
}, async () => {
  const module = await import(pathToFileURL(process.env.DSH_TOOLS_MODULE!).href);
  const f = fixture();
  const release = await configureHostSessionServices(f.agent, f.request, { loadMcpPlugin });
  try {
    const tool = f.tools.get("loop_exec");
    const parameters = module.valueSchemaSpecToJsonSchema(tool.parameters);
    module.assertSupportedJsonSchema(parameters);
    assert.deepEqual(parameters.required, ["argv"]);
    assert.equal(parameters.properties.input.type, "object");
    assert.equal(parameters.properties.input.additionalProperties, true);
    module.assertSupportedJsonSchema(tool.output.schema);
    assert.deepEqual(tool.output.schema.required, ["exitCode", "stdout", "stderr"]);
    assert.throws(() => module.assertSupportedJsonSchema({ type: "object", properties: { exitCode: { type: "number", required: true } } }), /required/);
  } finally { await release(); }
});
