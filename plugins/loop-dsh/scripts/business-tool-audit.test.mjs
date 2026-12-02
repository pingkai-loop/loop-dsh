import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditBusinessTools } from "./business-tool-audit.mjs";

test("the host may report the working directory without changing it", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "loop-business-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const call = { type: "tool/call", seq: 1, data: { name: "working_directory", arguments: {} } };
  await auditBusinessTools([call], cwd);
  call.data.arguments = { cd: cwd };
  await auditBusinessTools([call], cwd);
  for (const args of [{ cd: ".." }, { cd: join(cwd, "other") }, { cd: cwd, extra: true }]) {
    call.data.arguments = args;
    await assert.rejects(auditBusinessTools([call], cwd), /non-Loop tool/);
  }
});

test("native file delivery stays inside the current case and is not business evidence", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-business-delivery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "case"); await mkdir(cwd);
  await writeFile(join(cwd, "inventory.md"), "inventory");
  await writeFile(join(root, "private.json"), "private");
  await symlink(join(root, "private.json"), join(cwd, "escape.md"));
  const calls = path => [{ data: { name: "present", arguments: { files: [{ path }] } } }];
  await auditBusinessTools(calls("inventory.md"), cwd);
  await assert.rejects(auditBusinessTools(calls("../private.json"), cwd), /outside/);
  await assert.rejects(auditBusinessTools(calls("escape.md"), cwd), /symlink/);
  await assert.rejects(auditBusinessTools(calls("."), cwd), /regular file/);
});

test("business evidence distinguishes host-rejected unknown calls from executed tools", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "loop-business-rejected-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const call = { type: "tool/call", seq: 2, data: { turn: 1, step: 1, callId: "unknown-call", name: "unavailable_tool", arguments: "{}" } };
  const rejected = { type: "tool/result", seq: 3, sourceEventSeqs: [2], data: {
    turn: 1, step: 1, error: { name: "ToolNotFoundError", code: "UNKNOWN_TOOL" },
    message: { toolCallId: "unknown-call", isError: true, content: [{ type: "text", text: "Unknown tool" }] },
  } };
  await auditBusinessTools([call], cwd, { contextEvents: [call, rejected] });
  await assert.rejects(auditBusinessTools([call], cwd), /non-Loop tool/);
  const unidentifiedCall = structuredClone(call), unidentifiedResult = structuredClone(rejected);
  delete unidentifiedCall.data.callId; delete unidentifiedResult.data.message.toolCallId;
  await assert.rejects(auditBusinessTools([unidentifiedCall], cwd, { contextEvents: [unidentifiedCall, unidentifiedResult] }), /non-Loop tool/);
  for (const mutate of [
    result => { delete result.data.error; },
    result => { result.data.error.code = "EXECUTION_FAILED"; },
    result => { result.data.error.name = "ToolExecutionError"; },
    result => { result.data.message.isError = false; },
    result => { result.data.message.toolCallId = "another-call"; },
    result => { result.data.turn = 2; },
    result => { result.data.step = 2; },
    result => { result.sourceEventSeqs = [1]; },
    result => { result.seq = 1; },
  ]) {
    const result = structuredClone(rejected); mutate(result);
    await assert.rejects(auditBusinessTools([call], cwd, { contextEvents: [call, result] }), /non-Loop tool/);
  }
});

test("business evidence rejects private fixture reads and keeps local document artifacts", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-business-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "case"); await mkdir(cwd);
  const call = (name, args) => ({ data: { name, arguments: JSON.stringify(args) } });
  await auditBusinessTools([call("todo_write", { todos: [{ content: "Read the Loop document", status: "in_progress" }] })], cwd);
  await auditBusinessTools([call("loop_guide", { topic: "resources" })], cwd);
  await auditBusinessTools([call("wait_agent", { timeout_ms: 15000 })], cwd);
  await auditBusinessTools([call("get_goal", {})], cwd);
  await auditBusinessTools([call("schedule_view", { id: "sch_test" }), call("schedule_list", { active: false })], cwd);
  for (const name of ["schedule_create", "schedule_edit"]) {
    await assert.rejects(auditBusinessTools([call(name, { id: "sch_test" })], cwd), /non-Loop tool/);
  }
  await auditBusinessTools([call("bash", { command: "ls -la" }), call("bash", { command: "pwd -P", workdir: "." })], cwd);
  for (const command of ["ls ../", "ls -RL", "ls; cat ../business-fixtures.json", "pwd && curl localhost", "ls $(cat secret)", "cat ../document.md"]) {
    await assert.rejects(auditBusinessTools([call("bash", { command })], cwd), /literal|outside|Unsafe/);
  }
  await assert.rejects(auditBusinessTools([call("bash", { command: "ls", workdir: root })], cwd), /outside/);
  await auditBusinessTools([call("loop_exec", { argv: ["kb", "write"], input: { markdownFile: "./document.md" } }), call("write", { file_path: "document.md" })], cwd);
  await assert.rejects(auditBusinessTools([call("read", { file_path: "../business-fixtures.json" })], cwd), /outside/);
  await assert.rejects(auditBusinessTools([call("grep", { path: root, pattern: "secret" })], cwd), /outside/);
  await assert.rejects(auditBusinessTools([call("loop_exec", { argv: ["kb", "write", JSON.stringify({ contentJSONFile: "../business-fixtures.json" })] })], cwd), /outside/);
  await symlink(root, join(cwd, "escape"));
  await assert.rejects(auditBusinessTools([call("bash", { command: "ls", workdir: "escape" })], cwd), /symlink/);
  await assert.rejects(auditBusinessTools([call("read", { file_path: "escape/private.json" })], cwd), /symlink/);
  await assert.rejects(auditBusinessTools([call("Shell", { command: "cat ../business-fixtures.json" })], cwd), /non-Loop tool/);
});

test("business evidence permits byte-preserving copies of explicit input artifacts only", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-business-copy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "case"); await mkdir(cwd);
  const artifact = join(root, "authorized input.bin");
  await writeFile(artifact, Buffer.from([0, 255, 10]));
  await writeFile(join(root, "private.json"), "private");
  await writeFile(join(cwd, "local.bin"), "local\n");
  const call = (name, args) => ({ data: { name, arguments: JSON.stringify(args) } });
  const options = { readOnlyFiles: [artifact] };
  for (const command of [`cp '${artifact}' ./copy.bin`, `cp -- "${artifact}" .`, "cp local.bin 'local copy.bin'"]) {
    await auditBusinessTools([call("bash", { command })], cwd, options);
  }
  await auditBusinessTools([call("read", { file_path: artifact })], cwd, options);
  await assert.rejects(auditBusinessTools([call("bash", { command: `cp '${artifact}' copy.bin` })], cwd), /outside/);
  await assert.rejects(auditBusinessTools([call("write", { file_path: artifact })], cwd, options), /outside/);
  for (const command of ["cp ../private.json copied.json", "cp local.bin ../output.bin", "cp local.bin $(pwd)/out", "cp local.bin out; pwd", "cp -R . out", "cp local.bin 'unterminated", "cp local.bin out extra"]) {
    await assert.rejects(auditBusinessTools([call("bash", { command })], cwd, options));
  }
  await mkdir(join(cwd, "destination"));
  await symlink(join(root, "private.json"), join(cwd, "destination", "local.bin"));
  await assert.rejects(auditBusinessTools([call("bash", { command: "cp local.bin destination" })], cwd, options), /symlink/);
});

test("business evidence recognizes the current native memory input without exposing host state", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-business-memory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "case"); await mkdir(cwd);
  const agent = join(root, "daemon", "agents", "agt_current");
  const mounted = join(agent, "sessions", "native_current", "memory");
  const memory = join(agent, "memory"); await mkdir(memory, { recursive: true });
  await mkdir(join(agent, "sessions", "native_current"), { recursive: true });
  await symlink(memory, mounted);
  await writeFile(join(memory, "notes.md"), "Native context");
  const context = (path = mounted, type = "system/message", section = "loop-base", seq = 1) => ({ type, seq, data: { message: {
    source: { kind: "system-prompt", sections: [{ name: section, state: "active", contentIndex: 0 }] },
    content: [{ type: "text", text: `- Memory root: **\`${path}\`** (\`memory/\`).` }],
  } } });
  const call = (name, path) => ({ type: "tool/call", seq: 2, data: { name, arguments: JSON.stringify({ file_path: path }) } });
  const options = { contextEvents: [context()] };
  const listing = path => ({ type: "tool/call", seq: 2, data: { name: "bash", arguments: { command: `ls "${path}" 2>/dev/null` } } });
  await auditBusinessTools([listing(mounted)], cwd, options);
  await assert.rejects(auditBusinessTools([listing(mounted)], cwd), /outside/);
  // Both real input and a missing optional identity file are legitimate reads.
  await auditBusinessTools([call("read", join(mounted, "notes.md")), call("read", join(mounted, "system", "identity.md"))], cwd, options);
  await assert.rejects(auditBusinessTools([call("write", join(mounted, "notes.md"))], cwd, options), /outside/);
  for (const path of [join(root, "private.json"), join(agent, "exec-token"), join(agent, "sessions", "other", "memory", "notes.md"), join(root, "daemon", "agents", "agt_other", "memory", "notes.md")]) {
    await assert.rejects(auditBusinessTools([call("read", path)], cwd, options), /outside/);
  }
  for (const event of [context(mounted, "user/message"), context(mounted, "system/message", "context:file-reference"), context(mounted, "system/message", "loop-base", 3), context(root)]) {
    await assert.rejects(auditBusinessTools([call("read", join(mounted, "notes.md"))], cwd, { contextEvents: [event] }), /outside/);
  }
  await symlink(root, join(memory, "escape"));
  await assert.rejects(auditBusinessTools([call("read", join(mounted, "escape", "private.json"))], cwd, options), /symlink/);
  const wrongMount = join(agent, "sessions", "wrong", "memory");
  await mkdir(join(agent, "sessions", "wrong")); await symlink(root, wrongMount);
  await assert.rejects(auditBusinessTools([call("read", join(wrongMount, "private.json"))], cwd, { contextEvents: [context(wrongMount)] }), /Agent owner/);
  await assert.rejects(auditBusinessTools([call("read", join(mounted, "notes.md"))], cwd, { contextEvents: [context(), { type: "system/message", seq: 2, data: { message: { source: { kind: "system-prompt", sections: [] }, content: [] } } }] }), /outside/);
});


test("business shell observations validate each operation and resolved input path", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-business-observations-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "case"); await mkdir(cwd);
  await mkdir(join(cwd, "input files"));
  await symlink(root, join(cwd, "escape"));
  const audit = command => auditBusinessTools([{ data: { name: "bash", arguments: { command } } }], cwd);
  for (const command of [
    'ls -la memory/ 2>/dev/null || echo "memory/ not found or empty"',
    'pwd && ls -- "input files"', 'ls "input files"; echo "directory inspected"',
    "ls './input files' 2>/dev/null", 'echo "literal | ; && text"', 'pwd\nls .',
    'test -f download.bin && echo EXISTS || echo NOT_FOUND', '[ ! -d "input files" ]',
    'test -f readback.json && echo "EXISTS" && wc -c readback.json',
    'ls -la upload.bin 2>&1 && pwd', 'cat -- local.json', 'head -c 200 readback.json',
    'tail -n 10 readback.json', 'head -c200 readback.json', 'tail -10 readback.json',
    'cat -n local.json; head -- local.json', 'wc -cl -- "input files/document.json" 2>/dev/null',
  ]) await audit(command);
  for (const command of [
    'ls ../', 'ls escape', 'ls -R .', 'ls -L .', 'ls --color=always .',
    'pwd || curl localhost', 'echo "$(cat ../private.json)"', 'ls > output',
    'ls 2>/tmp/capture', 'ls 2>/dev/null; cat ../private.json', 'ls | cat',
    'ls &', 'ls *', 'ls {a,b}', 'ls `pwd`', 'ls "unterminated',
    'ls ".""./private"', 'ls ./"escape"', 'ls . -L',
    'echo ok\ncat ../private.json',
    'test -f ../private.json', '[ -d escape ]', 'test -f local.bin -o -f ../private.json',
    '[ -f local.bin', 'test -n local.bin', 'ls escape[0]', 'test -f escape[0]/private.json',
    'wc -c ../private.json', 'wc -c escape/private.json', 'wc --files0-from=../private.json',
    'cat', 'cat -', 'head -c', 'head -c ../private.json', 'tail -f local.json',
    'head -c 10 ../private.json', 'tail -n 10 escape/private.json', 'head -c 10 -',
    'cat local.json > overwritten.json', 'cat -- ../private.json', 'tail --pid=1 local.json',
    'wc', 'wc -c local.bin > rewritten.bin', 'ls 2>&2', 'ls 1>&2',
  ]) await assert.rejects(audit(command), undefined, command);
});

test("native output provenance allows observations while rejecting local file writes", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-output-provenance-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "source.bin"), Buffer.from([0, 255, 10]));
  const call = (name, args) => ({ data: { name, arguments: JSON.stringify(args) } });
  const options = { localWrites: false };
  await auditBusinessTools([
    call("loop_exec", { argv: ["drive", "cp"], input: { src: "drive://native/file", dst: "download.bin" } }),
    call("bash", { command: "ls -la download.bin", workdir: "." }),
    call("read", { file_path: "download.bin" }),
    call("todo_write", { todos: [] }),
  ], root, options);
  for (const mutation of [
    call("bash", { command: "cp source.bin download.bin", workdir: "." }),
    call("write", { file_path: "download.bin", content: "recreated" }),
    call("edit", { file_path: "download.bin", old_string: "old", new_string: "new" }),
  ]) {
    await assert.rejects(auditBusinessTools([mutation], root, options), /Local file writes/);
    await auditBusinessTools([mutation], root);
  }
});
