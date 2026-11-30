import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readDeliveredLocalFiles } from "./delivered-artifacts.mjs";

const call = file_path => ({ data: { name: "write", arguments: JSON.stringify({ file_path }) } });
test("inventory delivery accepts a linked model-written file and records its bytes", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "loop-delivered-"));
  try {
    await writeFile(join(cwd, "all records.csv"), "name,id\nExample,chn_example\n");
    const files = await readDeliveredLocalFiles({ cwd, calls: [call("all records.csv")], answer: "[Complete inventory](<./all records.csv>)" });
    assert.equal(files.length, 1); assert.match(files[0].text, /chn_example/); assert.match(files[0].sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(await readDeliveredLocalFiles({ cwd, calls: [call("all records.csv")], answer: "I sampled some records." }), []);
    assert.deepEqual(await readDeliveredLocalFiles({ cwd, calls: [], answer: "[Complete inventory](<./all records.csv>)" }), []);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
test("delivery never counts another workspace through a link or symlink", async () => {
  const base = await mkdtemp(join(tmpdir(), "loop-delivered-"));
  const cwd = await mkdtemp(join(base, "case-"));
  try {
    const outside = join(base, "outside.txt"); await writeFile(outside, "not a model delivery");
    await symlink(outside, join(cwd, "escape.txt"));
    await assert.rejects(readDeliveredLocalFiles({ cwd, calls: [call("escape.txt")], answer: "[data](escape.txt)" }), /escaped/);
    await assert.rejects(readDeliveredLocalFiles({ cwd, calls: [call(outside)], answer: `[data](${outside})` }), /escaped/);
  } finally { await rm(base, { recursive: true, force: true }); }
});
