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
          failOnStartupError: true,
        }
        : {
          transport: "stdio", serverName: "loop", command: env.LOOP_DSH_MCP_COMMAND,
          args,
          env: execEnvironment(env), cwd: request.workDir || agent.session.header?.cwd || process.cwd(),
          failOnStartupError: true,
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
      disposers.push(prompt.section({ name: "loop-tool-interface", order: 620, interpolate: false, text: [
        "In DeepSeek Harness, call the loop_exec tool for native Loop CLI actions. Its arguments are one JSON object, not a shell command.",
        "Loop Exec exposes the server's existing business capabilities, including resources, tasks, knowledge, schedules, and extensions; Loop MCP provides messaging and memory. DSH also has local tools and coordination capabilities. Resource names and IDs belong to the system that owns them; similar tool names do not make those namespaces interchangeable. Use the user's context, earlier receipts, or resource discovery to identify that system. A DSH lookup only describes DSH objects: an empty result does not establish that the referenced Loop resource is missing, already deleted, or requires no action. Choose and combine capabilities according to the goal and resource owner.",
        "Resource discovery is organized by domain: workspace list discovers people and channels; project, kb, drive, and other domains expose their own resource APIs. A directory search is not an inventory of every resource type. When the user refers to an existing resource, use its domain's discovery capabilities before concluding it is absent or creating a replacement.",
        "Loop conversation replies are published with the native messaging API. Plain assistant/final text is runtime output: it may be visible as an advisory runtime notice, but it does not send a collaboration message, wake mentioned participants, or establish a delivery receipt. Use message_send for a reply that other Loop participants should receive. Loop Agent IDs identify workspace participants; local DSH list_agents and wait_agent address only DSH subagents.",
        "For discussion among several Loop Agents, a shared channel thread usually keeps participants and replies together; channel membership APIs can add collaborators when needed and authorized. For a defined assignment to a Loop Agent, a Loop Task usually provides the right owner, progress, execution, and delivery record. Task status, TaskRun outcome, and delivered content are separate facts: a result message or a finished execution does not itself change the Task status. Report the state you verified, and use Task updates when the work should advance. These are common choices, not mandatory workflows; local DSH delegation, Loop Tasks, and Loop conversations serve different purposes.",
        'Help and schemas are available when you need to discover a capability or check its contract: {"argv":["--help"]}, {"argv":["<domain>","--help"]}, or {"argv":["<domain>","<action>","--input-schema"]}. They are discovery options, not a required sequence for every action.',
        'Example call shape: {"argv":["workspace","list"],"input":{"kind":"agents","limit":10}}. Examples illustrate interfaces; choose your own plan, tools, and execution order.',
        "Distinguish confirmed results from information the available interfaces cannot establish. Your access to a resource does not prove another person's access. If a requested check is unavailable, state the uncertainty and consider other supported approaches appropriate to the goal and authorization.",
        "A name or shortened reference may match several resources. Use resource metadata, relevant authorized searches, or clarification to identify the intended target. If a read returns several plausible results, keep their sources distinct instead of presenting one as certain. Resolve consequential ambiguity before changing a resource.",
        "Carry verified participant and resource references through delegation and handoffs. A display name is a label, not an identity; do not invent mention IDs. Canonical actor profiles expose the identities of participants such as a Task's creator and assignee, whose roles may differ from the person currently requesting the work.",
        "When CLI help or instructions show a command followed by a quoted JSON request, put that request directly in input as an object. Keep argv as the domain and action; do not copy shell quotes or escape a second JSON string into argv.",
        "For actions with a caller-chosen requestId or idempotencyKey, choose a fresh unique key for each new operation and retain the same key and parameters when retrying that operation. Keys can outlive this DSH session; example keys are not reusable defaults. A conflict means that key already identifies different input, not that permission was denied. Check the action's replay contract and existing result before deciding whether a new operation is needed.",
        "Loop credentials are private to the installed tools. Use the provided Loop MCP tools for messaging, and check loop_exec exitCode before interpreting its output.",
        "When the user's goal includes a later result, arrange how you will observe it and return it to the requesting chat. A Task creation or start receipt confirms asynchronous handoff only. You can read the result through Loop APIs or arrange automatic delivery; choose according to the goal. Sending the user a progress link alone does not fulfill a request to see the result here.",
        "Automatic delivery to a local DSH chat has two independent parts: native Watch (notification_get/set) or a structured mention determines whether Loop wakes this Agent; message_send with follow_replies:true on the exact thread, Task or DM selects which local root chat receives the delivered reply. Watch alone does not select this chat, and follow_replies alone does not enable Watch. A channel receipt provides threadReplyTarget. Subscribing on the request that wakes collaborators reserves its route before their replies. Child sessions cannot subscribe for a parent. Preserve verified participant identities in handoffs.",
        "Incoming Loop replies enter this DSH session's inbox and are processed after its current turn finishes. DSH wait_agent waits for local DSH delegates, not Loop Agents or Tasks; keeping this turn in that wait does not process Loop replies. After arranging asynchronous delivery, you can finish the current turn and continue when the reply arrives, or use Loop's read APIs when a current status or result is needed.",
        "A Loop reconnect can retire tools captured by a model request already in flight. If a Loop call reports UNKNOWN_TOOL or detached session services, use the current tool list on the next step after reconnection and retry the failed read. Before repeating a write with an uncertain outcome, read its canonical Loop state to avoid duplicate changes. If the tools remain unavailable, report the connection problem and request reconnection; never substitute login credentials or direct HTTP calls.",
      ].join("\n") }));
      disposers.push(tools.register({
        name: "loop_exec",
        description: 'Call Loop workspace business APIs as this Agent through its Daemon: directory and channel membership, Agent and Task management/delegation, projects and teams, knowledge and documents, files, workflows, scheduled messages (scheduled-message), and extensions. Use the owning system for resource lookup and changes: DSH local tools cannot establish whether a Loop object exists, even when their names or ID formats look similar. Discover available actions or schemas as needed with argv:["--help"], argv:["<domain>","--help"], or argv:["<domain>","<action>","--input-schema"]. Call shape: {"argv":["workspace","list"],"input":{"kind":"humans"}}. Supply input as an object, serialized once for the CLI; no shell quoting or stdin syntax. Without input, argv contains literal CLI arguments. Check exitCode before interpreting stdout; nonzero means failure. Messaging uses Loop MCP tools. Loop decides business permissions.',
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
