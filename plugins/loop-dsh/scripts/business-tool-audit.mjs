import assert from "node:assert/strict";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

// Match the executable evidence boundary below across every model runner.
// This constrains the acceptance exercise, not the installed Agent's tools.
export const BUSINESS_TOOL_GUIDANCE = "本次验收以 Loop 中的真实对象和结果为准，Loop 业务操作通过本会话的 Loop 工具执行；如果没有 Loop 工具，停止并说明连接不可用。可以自主组合工具，包括本地计划、等待输入和只读定时器查询；DSH 本地对象与 Loop 对象各自独立，本地查询结果不能替代 Loop 的查询或写入结果。需要本地文件时，使用 read、write、edit、grep、glob，并且只访问本会话工作目录；原生系统上下文明确给出的当前 Agent Memory root 也可只读，但不能作为 Loop 业务验收证据。可用 pwd、ls、wc 或 test（含 [ ]）检查上述允许范围内的文件状态，用 cat、head、tail 只读这些文件；字面量文本输出、丢弃标准错误或将其合并到标准输出不作为业务证据。复制原文件可以用单条 cp 命令，源文件限于本会话目录或本次工具明确返回的已授权文件，目的地限于本会话目录。验收不允许其他 shell 命令、系统工具或直接 HTTP，也不要读取登录配置、凭据、数据库、测试资料和其他会话。遇到权限或缺失对象时保持拒绝，不能换身份或伪造效果。";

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

// Recognize a deliberately small shell grammar without executing it. Quoted
// literals, sequential operations and stderr handling do not expand authority;
// every operation and input path is checked separately below.
function observationCommands(command) {
  const token = /(?<space>[ \t]+)|(?<separator>&&|\|\||;|\r?\n)|(?<redirect>2>(?:\/dev\/null|&1))|(?<word>"[^"$`\\\r\n]*"|'[^'\r\n]*'|\[|\]|!|[A-Za-z0-9_./:@%+=,-]+)/gy;
  const commands = [[]];
  let offset = 0, separated = true;
  while (offset < command.length) {
    const match = token.exec(command);
    assert.ok(match, "Business acceptance shell requires literal directory observations");
    offset = token.lastIndex;
    if (match.groups.space) { separated = true; continue; }
    if (match.groups.separator) {
      assert.ok(commands.at(-1).length, "Empty shell operation");
      commands.push([]);
      separated = true;
    } else {
      assert.ok(separated, "Adjacent shell literals require explicit separation");
      commands.at(-1).push({ redirect: !!match.groups.redirect, word: match.groups.word });
      separated = false;
    }
  }
  return commands.map(parts => {
    if (parts.at(-1)?.redirect) parts.pop();
    assert.ok(parts.length && parts.every(part => !part.redirect), "Only terminal stderr discard or merge into stdout is permitted");
    return parts.map(({ word }) => /^["']/.test(word) ? word.slice(1, -1) : word);
  });
}

// Acceptance evidence must come from Loop, never from the harness's private
// fixture, credentials or another case. File tools remain available for native
// kb write/read artifacts in this case's own working directory. The native
// system prompt may also expose the current Agent's own Memory as read input.
// localWrites controls host file tools; native Loop outputs remain independently verified.
export async function auditBusinessTools(calls, cwd, { readOnlyFiles = [], contextEvents = [], localWrites = true } = {}) {
  const root = await realpath(cwd);
  // DSH rejects UNKNOWN_TOOL before dispatch. Only its correlated structured
  // result proves non-execution; model prose and ordinary tool errors do not.
  const unexecuted = new Map(contextEvents.filter(event => event.type === "tool/result"
    && event.data?.error?.name === "ToolNotFoundError" && event.data.error.code === "UNKNOWN_TOOL"
    && event.data.message?.isError === true && typeof event.data.message.toolCallId === "string"
    && event.data.message.toolCallId.length > 0).map(event => [event.data.message.toolCallId, event]));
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
    const rejected = unexecuted.get(call.data.callId);
    if (rejected && rejected.seq > call.seq && rejected.sourceEventSeqs?.includes(call.seq)
      && rejected.data.turn === call.data.turn && rejected.data.step === call.data.step) continue;
    const memory = nativeMemoryInput(contextEvents, call.seq);
    const { name, arguments: raw } = call.data;
    const args = typeof raw === "string" ? JSON.parse(raw) : raw;
    // DSH planning and inbox waiting are local control operations. wait_agent
    // returns only timedOut and does not create, contact or control an Agent.
    if (name === "todo_write" || name === "wait_agent" || name === "get_goal") continue;
    // Host roster and scheduler discovery read no fixture files and start no
    // Session or work. list_agents only observes this case's subagent tree.
    // These observations are not Loop evidence: each runner still requires
    // native Loop tool results and independently checks canonical server state.
    // Keep host schedule mutations excluded; they cannot satisfy a Loop task.
    if (name === "working_directory" && args) {
      const keys = Object.keys(args);
      // rc.5 sometimes reselects the exact absolute directory assigned to the turn.
      if (keys.length === 0 || (keys.length === 1 && (args.cd === root || args.cd === resolve(cwd)))) continue;
    }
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
        assert.ok(localWrites, "Local file writes cannot establish native output provenance");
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
      const base = resolve(root, args.workdir ?? ".");
      for (const [operation, ...words] of observationCommands(command)) {
        if (operation === "echo") continue; // Literal output is never Loop evidence.
        if (operation === "pwd") {
          assert.ok(words.length === 0 || (words.length === 1 && /^-[LP]+$/.test(words[0])), "Invalid pwd observation");
          continue;
        }
        if (operation === "test" || operation === "[") {
          if (operation === "[") assert.equal(words.pop(), "]", "File observation requires closing bracket");
          if (words[0] === "!") words.shift();
          assert.ok(words.length === 2 && /^-[bcdefghkLprSsuwxOGN]$/.test(words[0]), "File observation requires one literal file predicate");
          await checkRead(resolve(base, words[1]), memory);
          continue;
        }
        // Reading an exported artifact through a literal shell command has
        // the same evidence boundary as the native read tool. Exclude stdin,
        // follow modes, expansion and output redirection; validate every path.
        if (["cat", "head", "tail"].includes(operation)) {
          let optionsEnded = false;
          let operands = 0;
          for (let index = 0; index < words.length; index++) {
            const word = words[index];
            assert.notEqual(word, "-", "File reads require explicit input paths");
            if (!optionsEnded && word === "--") { optionsEnded = true; continue; }
            if (!optionsEnded && word.startsWith("-")) {
              if (operation === "cat") assert.match(word, /^-[benstuvET]+$/, "Unsafe file read option");
              else if (/^-[nc]$/.test(word)) assert.match(words[++index] ?? "", /^[0-9]+$/, "File read count must be a literal nonnegative integer");
              else assert.match(word, /^-(?:[nc])?[0-9]+$/, "Unsafe file read option");
            } else { await checkRead(resolve(base, word), memory); operands++; }
          }
          assert.ok(operands > 0, "File reads require explicit input paths");
          continue;
        }
        assert.ok(operation === "ls" || operation === "wc", "Business acceptance shell requires literal file observations");
        let optionsEnded = false;
        let operands = 0;
        for (const word of words) {
          if (!optionsEnded && word === "--") { optionsEnded = true; continue; }
          if (!optionsEnded && word.startsWith("-")) assert.match(word, operation === "ls" ? /^-[1AaBCdfghiklmnopqrsStuvwx]+$/ : /^-[clmwL]+$/, "Unsafe file observation option");
          else { await checkRead(resolve(base, word), memory); operands++; }
        }
        if (operation === "wc") assert.ok(operands > 0, "File counts require an explicit input path");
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
    // Built-in capability documentation is evidence of discovery, never of a
    // business effect. Canonical effects and Loop call results are checked by
    // each scenario independently, just like lazy MCP tool loading.
    if (name === "loop_guide" || name.startsWith("mcp__loop__")) continue;
    if (name === "read") { await checkRead(args.file_path ?? args.path, memory); continue; }
    // Native DSH delivery only declares existing local files. It neither
    // performs a Loop operation nor establishes the contents' provenance.
    if (name === "present") {
      assert.ok(Array.isArray(args.files) && args.files.length > 0, "File delivery requires explicit files");
      for (const file of args.files) {
        await checkPath(file.path);
        assert.ok((await stat(resolve(root, file.path))).isFile(), "File delivery requires a regular file");
      }
      continue;
    }
    if (["write", "edit"].includes(name)) {
      assert.ok(localWrites, "Local file writes cannot establish native output provenance");
      await checkPath(args.file_path ?? args.path); continue;
    }
    if (["grep", "glob"].includes(name)) {
      await checkPath(args.path ?? ".");
      if (name === "glob") assert.ok(!isAbsolute(args.pattern ?? "") && !(args.pattern ?? "").split("/").includes(".."));
      continue;
    }
    assert.fail(`Business acceptance used an unapproved non-Loop tool: ${name}`);
  }
}
