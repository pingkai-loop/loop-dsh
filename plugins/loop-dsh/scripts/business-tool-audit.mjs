import assert from "node:assert/strict";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

// Match the executable evidence boundary below across every model runner.
// This constrains the acceptance exercise, not the installed Agent's tools.
export const BUSINESS_TOOL_GUIDANCE = "本次验收以 Loop 中的真实对象和结果为准，Loop 业务操作通过本会话的 Loop 工具执行；如果没有 Loop 工具，停止并说明连接不可用。可以自主组合工具，包括本地计划、等待输入和只读定时器查询；DSH 本地对象与 Loop 对象各自独立，本地查询结果不能替代 Loop 的查询或写入结果。需要本地文件时，使用 read、write、edit、grep、glob，并且只访问本会话工作目录；原生系统上下文明确给出的当前 Agent Memory root 也可只读，但不能作为 Loop 业务验收证据。可用 pwd 或 ls 查看当前目录。复制原文件可以用单条 cp 命令，源文件限于本会话目录或本次工具明确返回的已授权文件，目的地限于本会话目录。验收不允许其他 shell 命令、系统工具或直接 HTTP，也不要读取登录配置、凭据、数据库、测试资料和其他会话。遇到权限或缺失对象时保持拒绝，不能换身份或伪造效果。";

function nativeMemoryInput(contextEvents, seq) {
  // Only the native section in the latest actual system prompt is authority.
  // User text, tool results and a later prompt cannot grant a read retrospectively.
  const event = contextEvents.findLast(event => event.type === "system/message" && event.seq <= seq);
  const message = event?.data?.message;
  if (message?.source?.kind !== "system-prompt") return;
  const section = message.source.sections?.find(section => section.name === "loop-base" && section.state === "active");
  const text = message.content?.[section?.contentIndex]?.text;
  const mount = text?.match(/^- Memory root: \*\*`([^`]+)`\*\*/m)?.[1];
  if (!mount || !isAbsolute(mount) || resolve(mount) !== mount || basename(mount) !== "memory") return;
  const session = dirname(mount), agent = dirname(dirname(session));
  if (basename(dirname(session)) !== "sessions" || basename(dirname(agent)) !== "agents") return;
  // Native per-session memory is mounted from this same Agent's memory owner.
  return { mount, owner: resolve(agent, "memory") };
}

// Acceptance evidence must come from Loop, never from the harness's private
// fixture, credentials or another case. File tools remain available for native
// kb write/read artifacts in this case's own working directory. The native
// system prompt may also expose the current Agent's own Memory as read input.
export async function auditBusinessTools(calls, cwd, { readOnlyFiles = [], contextEvents = [] } = {}) {
  const root = await realpath(cwd);
  // Explicit tool-returned input artifacts, not an external directory grant.
  const readable = new Map(await Promise.all(readOnlyFiles.map(async file => [resolve(file), await realpath(file)])));
  const inside = (path, boundary = root) => { const r = relative(boundary, path); return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith("../")); };
  const checkResolvedPath = async (candidate, boundary = root) => {
    let ancestor = candidate;
    for (;;) {
      try { assert.ok(inside(await realpath(ancestor), boundary), "Business acceptance followed a symlink outside its authorized directory"); break; }
      catch (error) { if (error.code !== "ENOENT") throw error; ancestor = dirname(ancestor); }
    }
  };
  const checkPath = async value => {
    assert.equal(typeof value, "string", "File tool paths must be explicit strings");
    const candidate = resolve(root, value);
    assert.ok(inside(candidate), "Business acceptance accessed files outside its own case directory");
    await checkResolvedPath(candidate);
  };
  const inputFiles = async input => {
    if (!input || typeof input !== "object") return;
    for (const [key, value] of Object.entries(input)) {
      if (["contentFile", "contentJSONFile", "markdownFile", "saveTo"].includes(key) && value) await checkPath(value);
    }
  };
  const checkRead = async (value, memory) => {
    assert.equal(typeof value, "string", "File tool paths must be explicit strings");
    const candidate = resolve(root, value);
    if (readable.has(candidate)) {
      assert.equal(await realpath(candidate), readable.get(candidate), "Authorized input artifact changed its path");
      return;
    }
    if (memory && inside(candidate, memory.mount)) {
      const owner = await realpath(memory.owner);
      assert.equal(await realpath(memory.mount), owner, "Native memory mount changed its Agent owner");
      await checkResolvedPath(candidate, owner);
      return;
    }
    await checkPath(candidate);
  };
  for (const call of calls) {
    const memory = nativeMemoryInput(contextEvents, call.seq);
    const { name, arguments: raw } = call.data;
    const args = typeof raw === "string" ? JSON.parse(raw) : raw;
    // DSH planning and inbox waiting are local control operations. wait_agent
    // returns only timedOut and does not create, contact or control an Agent.
    if (name === "todo_write" || name === "wait_agent") continue;
    // Host roster and scheduler discovery read no fixture files and start no
    // Session or work. list_agents only observes this case's subagent tree.
    // These observations are not Loop evidence: each runner still requires
    // native Loop tool results and independently checks canonical server state.
    // Keep host schedule mutations excluded; they cannot satisfy a Loop task.
    if (name === "list_agents" || name === "schedule_list" || name === "schedule_view") continue;
    // MCP catalog discovery is metadata, not resource content or business
    // evidence. Native Loop results and canonical effects are checked below
    // by each scenario regardless of these optional discovery calls.
    if (name === "list_mcp_resources" || name === "list_mcp_resource_templates") continue;
    if (name === "bash") {
      assert.ok(!args.run_in_background, "File operations must finish in the current turn");
      await checkPath(args.workdir ?? ".");
      const command = String(args.command).trim();
      if (/^cp\s/.test(command)) {
        // Accept literal paths and quotes, never shell expansion or commands.
        assert.ok(!/[$`\\\n\r;&|<>()*?\[\]~]/.test(command), "File copy must use literal paths only");
        const operands = command.match(/^cp\s+(?:--\s+)?("[^"]+"|'[^']+'|[^\s"']+)\s+("[^"]+"|'[^']+'|[^\s"']+)$/);
        assert.ok(operands, "File copy requires one literal source and one destination");
        const argv = operands.slice(1).map(word => /^["']/.test(word) ? word.slice(1, -1) : word);
        assert.ok(argv.every(value => !value.startsWith("-")), "File copy options are not permitted");
        const base = resolve(root, args.workdir ?? ".");
        const source = resolve(base, argv[0]);
        let destination = resolve(base, argv[1]);
        await checkRead(source);
        assert.ok((await stat(source)).isFile(), "File copy source must be a regular file");
        await checkPath(destination);
        try { if ((await stat(destination)).isDirectory()) destination = resolve(destination, basename(source)); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
        await checkPath(destination);
        continue;
      }
      // Sequential literal directory observations still reveal no Loop data.
      // Each command must independently match; substitutions, pipelines, file
      // reads, recursion and arbitrary operands remain outside this evidence.
      const observations = command.split(/\s*(?:&&|;|\r?\n)\s*/);
      for (const command of observations) {
        assert.match(command, /^(?:pwd(?:\s+-[LP]+)?|ls(?:\s+-[1AaBCdfghiklmnopqrsStuvwx]+)*(?:\s+\.)?)$/,
          "Business acceptance shell use must contain only literal current-directory observations");
      }
      continue;
    }
    if (name === "loop_exec") {
      let input = args.input;
      const last = args.argv?.at(-1);
      if (!input && typeof last === "string" && last.startsWith("{")) input = JSON.parse(last);
      await inputFiles(input);
      continue;
    }
    if (name.startsWith("mcp__loop__")) continue;
    if (name === "read") { await checkRead(args.file_path ?? args.path, memory); continue; }
    if (["write", "edit"].includes(name)) { await checkPath(args.file_path ?? args.path); continue; }
    if (["grep", "glob"].includes(name)) {
      await checkPath(args.path ?? ".");
      if (name === "glob") assert.ok(!isAbsolute(args.pattern ?? "") && !(args.pattern ?? "").split("/").includes(".."));
      continue;
    }
    assert.fail(`Business acceptance used an unapproved non-Loop tool: ${name}`);
  }
}
