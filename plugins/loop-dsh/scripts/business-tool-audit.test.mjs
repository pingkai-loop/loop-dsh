import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditBusinessTools } from "./business-tool-audit.mjs";

test("business evidence rejects private fixture reads and keeps local document artifacts", async t => {
  const root = await mkdtemp(join(tmpdir(), "loop-business-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "case"); await mkdir(cwd);
  const call = (name, args) => ({ data: { name, arguments: JSON.stringify(args) } });
  await auditBusinessTools([call("todo_write", { todos: [{ content: "Read the Loop document", status: "in_progress" }] })], cwd);
  await auditBusinessTools([call("wait_agent", { timeout_ms: 15000 })], cwd);
  await auditBusinessTools([call("schedule_view", { id: "sch_test" }), call("schedule_list", { active: false })], cwd);
  for (const name of ["schedule_create", "schedule_edit"]) {
    await assert.rejects(auditBusinessTools([call(name, { id: "sch_test" })], cwd), /non-Loop tool/);
  }
  await auditBusinessTools([call("bash", { command: "ls -la" }), call("bash", { command: "pwd -P", workdir: "." })], cwd);
  for (const command of ["ls ../", "ls -RL", "ls; cat ../business-fixtures.json", "pwd && curl localhost", "ls $(cat secret)", "cat document.md"]) {
    await assert.rejects(auditBusinessTools([call("bash", { command })], cwd), /literal current-directory/);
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
