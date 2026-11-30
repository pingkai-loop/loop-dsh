import { loopGuides } from "./capability-guide.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

import type { DshAgentHandle, SessionOpenRequest } from "./runtime-bridge.js";
import { createLocalExecutionEpoch } from "./local-execution-epochs.js";

type Dispose = () => void | Promise<void>;

interface HostServices {
  get(name: string): any;
  on(event: string, listener: (...args: any[]) => any, options?: { global?: boolean }): Dispose;
  plugin(plugin: unknown, config: unknown): Promise<{ dispose(): Promise<void> }>;
}

/** Keep launch credentials in the owning session's registrations, never process.env. */
export async function configureHostSessionServices(
  agent: DshAgentHandle,
  request: SessionOpenRequest,
  options: { loadMcpPlugin?: () => Promise<unknown> } = {},
): Promise<Dispose> {
  const ctx = agent.ctx as unknown as HostServices;
  const disposers: Dispose[] = [];
  const lifetime = new AbortController();
  const executions = new Set<Promise<unknown>>();
  let disposal: Promise<void> | undefined;
  const dispose = () => disposal ??= (async () => {
    lifetime.abort(new Error("Loop session services have been detached"));
    const errors: unknown[] = [];
    for (const release of disposers.splice(0).reverse()) {
      try { await release(); } catch (error) { errors.push(error); }
    }
    await Promise.allSettled([...executions]);
    if (errors.length) throw new AggregateError(errors, "Could not release all Loop session services");
  })();
  const assertActive = () => {
    if (lifetime.signal.aborted) throw lifetime.signal.reason;
  };
  try {
    const executionEpoch = request.updateExecutionTurn ? createLocalExecutionEpoch(agent, request.updateExecutionTurn) : undefined;
    if (executionEpoch) disposers.push(() => executionEpoch.dispose());
    const prompt = ctx.get("systemPrompt");
    for (const [name, order, text] of [
      ["loop-base", 600, request.baseInstructions],
      ["loop-developer", 610, request.developerInstructions],
    ] as const) {
      if (text) disposers.push(prompt.section({ name, order, text, interpolate: false }));
    }

    const env = { ...request.loopEnv };
    if (env.LOOP_DSH_MCP_URL || env.LOOP_DSH_MCP_COMMAND) {
      // Resolve the host's public peer package only when opening a real session.
      const moduleName = "@deepseek-ai/dsh-mcp-client";
      const mcp = await (options.loadMcpPlugin?.() ?? import(moduleName));
      const args: unknown = env.LOOP_DSH_MCP_URL ? [] : JSON.parse(env.LOOP_DSH_MCP_ARGS || "[]") ?? [];
      if (!Array.isArray(args) || args.some(arg => typeof arg !== "string" || arg.includes("\0"))) throw new Error("Loop MCP arguments must be literal strings");
      const config = env.LOOP_DSH_MCP_URL
        ? {
          transport: "streamable-http", serverName: "loop", url: env.LOOP_DSH_MCP_URL,
          headers: { Authorization: `Bearer ${env.LOOP_DSH_MCP_TOKEN}`, "X-Loop-Host-Session-ID": request.sessionId },
          failOnStartupError: true, toolLoading: "on-demand", catalogDescriptionMaxLength: 80,
        }
        : {
          transport: "stdio", serverName: "loop", command: env.LOOP_DSH_MCP_COMMAND,
          args,
          env: execEnvironment(env), cwd: request.workDir || agent.session.header?.cwd || process.cwd(),
          failOnStartupError: true, toolLoading: "on-demand", catalogDescriptionMaxLength: 80,
        };
      if (env.LOOP_DSH_MCP_URL) {
        assertLoopbackURL(env.LOOP_DSH_MCP_URL, "Loop MCP");
        if (!env.LOOP_DSH_MCP_TOKEN) throw new Error("Loop MCP credential is missing");
      }
      const fiber = await ctx.plugin(mcp, config);
      disposers.push(() => fiber.dispose());
    } else {
      throw new Error("Loop MCP configuration is missing; refusing an attached session without Loop tools");
    }

    const baseURL = env.LOOP_DSH_MODEL_BASE_URL;
    if (baseURL && request.provider !== "host-default") {
      const model = env.LOOP_DSH_MODEL_ID || request.model;
      const api = ({ openai: "openai-completions", responses: "openai-responses", anthropic: "anthropic-messages" } as Record<string, string>)[env.LOOP_DSH_MODEL_WIRE_API || ""];
      if (!model || !api) throw new Error("Loop model binding is missing a supported wire API or model");
      const providers = ctx.get("piAiProviders");
      if (!providers) throw new Error("The DSH pi-ai provider plugin is required for an explicit Loop model binding");
      const route = `loop-${createHash("sha256").update(agent.session.id).digest("hex").slice(0, 24)}`;
      const key = env.LOOP_DSH_MODEL_API_KEY;
      const agents = ctx.get("agents");
      disposers.push(ctx.on("llm-pi-ai/request-headers", (call, headers: Headers, next: () => Headers) => {
        if (call.provider === route) {
          assertActive();
          if (call.baseURL !== baseURL) throw new Error("Loop model endpoint changed outside its binding");
          let caller = String(call.sessionId ?? "");
          const seen = new Set<string>();
          while (caller && caller !== agent.session.id && !seen.has(caller)) {
            seen.add(caller);
            caller = agents?.get?.(caller)?.session.header?.parentSession ?? "";
          }
          if (caller !== agent.session.id) throw new Error("Loop model binding belongs to a different session");
          if (key) headers.set(api === "anthropic-messages" ? "x-api-key" : "Authorization", api === "anthropic-messages" ? key : `Bearer ${key}`);
        }
        return next();
      }, { global: true }));
      disposers.push(providers.register(route, {
        displayName: "Loop session model", api, baseURL, models: [{ id: model }],
      }));
      if (!agent.model) throw new Error("DSH model selection is unavailable");
      const previous = agent.model.current?.() as Record<string, unknown> | undefined;
      agent.model.select({ provider: route, model, ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}) });
      if (previous?.provider && previous.provider !== route && previous.model) disposers.push(() => {
        const current = agent.model?.current?.() as Record<string, unknown> | undefined;
        if (current?.provider === route) agent.model?.select(previous);
      });
    }

    if (env.LOOP_EXEC_BASE_URL && env.LOOP_EXEC_TOKEN_FILE) {
      assertLoopbackURL(env.LOOP_EXEC_BASE_URL, "Loop Exec");
      const tools = ctx.get("tools");
      const binary = request.loopBinaryPath || join(homedir(), ".loop", "bin", process.platform === "win32" ? "loop.exe" : "loop");
      disposers.push(prompt.section({ name: "loop-tool-interface", order: 620, interpolate: false, text:
        "Loop manages remote workspace projects, tasks, schedules, knowledge, Agents, people and conversations through loop_exec and on-demand MCP tools. Local files, schedules, goals and subagents belong to DSH; their lookup results do not establish Loop resource state or absence. Discover resources through their owning domain: project, kb, workspace and others expose help/schema as needed. DSH list_agents describes local subagents, not Loop Agents. loop_guide offers optional capability guidance. Choose your workflow; unrelated local tasks need no Loop discovery."
      }));
      disposers.push(tools.register({
        name: "loop_guide",
        description: "Read optional Loop guidance for one relevant capability: discovery, resources, collaboration, delivery, or errors. Live action contracts remain in loop_exec help and schemas.",
        parameters: { type: "object", additionalProperties: false, properties: { topic: { type: "string", enum: Object.keys(loopGuides), required: true } } },
        output: { schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } }, render: (_args: unknown, result: unknown) => [{ type: "text", text: (result as { text: string }).text }] },
        async execute(value: unknown) {
          assertActive();
          const topic = (value as { topic?: unknown })?.topic;
          if (typeof topic !== "string" || !Object.hasOwn(loopGuides, topic)) throw new Error("Choose one Loop guide topic: discovery, resources, collaboration, delivery, or errors");
          return { text: loopGuides[topic as keyof typeof loopGuides] };
        },
      }));
      disposers.push(tools.register({
        name: "loop_exec",
        description: 'Call native Loop business APIs as this Agent. Domains include project (projects), task (assignments), scheduled-message (Loop reminders), kb (knowledge), and workspace (Agents, people, channels). DSH schedule_* tools address local session jobs, not Loop scheduled-message resources. Discover all domains with argv:["--help"], actions with ["<domain>","--help"], and input with ["<domain>","<action>","--input-schema"]. Call {argv:[domain,action],input:{...}} with an object, not quoted JSON. Check exitCode. For complete inventories, follow hasMore/nextCursor and deliver the requested records, inline or in a linked file. Reading all pages does not make an abbreviated answer complete; label summaries and samples as partial. Loop owns permissions; messaging and memory use Loop MCP tools.',
        parameters: { type: "object", additionalProperties: false, properties: {
          argv: { type: "array", required: true, items: { type: "string" }, description: "Literal arguments after loop exec. When input is present, use exactly the command group and action." },
          input: { type: "object", additionalProperties: true, description: "Optional native action request object. Use the live --input-schema. Do not stringify this object or also put JSON in argv." },
        } },
        output: {
          schema: { type: "object", additionalProperties: false, required: ["exitCode", "stdout", "stderr"], properties: { exitCode: { type: "number" }, stdout: { type: "string" }, stderr: { type: "string" } } },
          render: (_args: unknown, result: unknown) => [{ type: "text", text: JSON.stringify(result) }],
        },
        async execute(value: unknown, execution: { signal: AbortSignal }) {
          assertActive();
          const signal = AbortSignal.any([execution.signal, lifetime.signal]);
          signal.throwIfAborted();
          const argv = (value as { argv?: unknown } | null)?.argv;
          if (!Array.isArray(argv) || argv.some(arg => typeof arg !== "string" || arg.includes("\0"))) throw new Error("argv must contain literal string arguments");
          const input = (value as { input?: unknown } | null)?.input;
          const args = [...argv];
          if (input !== undefined) {
            if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be a JSON request object");
            if (argv.length !== 2 || argv.some(arg => !/^[a-z][a-z0-9-]*$/.test(arg))) throw new Error("With input, argv must contain only the command group and action; do not supply a second JSON request or schema flags");
            args.push(JSON.stringify(input));
          }
          const executionId = await executionEpoch?.current(signal);
          signal.throwIfAborted();
          const childEnv = execEnvironment(env);
          // The host never accepts a model-supplied execution identity or keeps
          // one in process.env. This tool captures only its own live DSH turn.
          delete childEnv.LOOP_EXEC_EXECUTION_ID;
          if (executionId) childEnv.LOOP_EXEC_EXECUTION_ID = executionId;
          const task = new Promise((resolve, reject) => {
            execFile(binary, ["exec", ...args], {
              cwd: request.workDir || agent.session.header?.cwd,
              env: childEnv, signal, maxBuffer: 4 * 1024 * 1024,
            }, (error, stdout, stderr) => {
              if (signal.aborted) return reject(signal.reason);
              if (error && typeof error.code !== "number") return reject(new Error("Could not execute the configured Loop CLI", { cause: error }));
              resolve({ exitCode: error?.code ?? 0, stdout, stderr });
            });
          });
          executions.add(task);
          try { return await task; } finally { executions.delete(task); }
        },
      }));
    }
    return dispose;
  } catch (error) {
    try { await dispose(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "Loop session setup and cleanup failed"); }
    throw error;
  }
}

function execEnvironment(loopEnv: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "SHELL"].includes(key) || key.startsWith("LC_")) env[key] = value;
  }
  for (const [key, value] of Object.entries(loopEnv)) {
    if (key.startsWith("LOOP_EXEC_") || key === "PATH" || key === "LOOP_CONFIG_DIR") env[key] = value;
  }
  return env;
}

function assertLoopbackURL(value: string, label: string): void {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || url.hash) {
    throw new Error(`${label} must use a numeric HTTP loopback URL`);
  }
}
