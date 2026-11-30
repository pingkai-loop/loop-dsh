import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Acceptance may verify a file instead of requiring large inventories inline.
// Count only files written by this turn and explicitly referenced in its answer.
export async function readDeliveredLocalFiles({ answer, calls, cwd }) {
  const root = await realpath(cwd), refs = new Set();
  for (const match of answer.matchAll(/\[[^\]]*\]\((?:<([^>]+)>|([^\)]+))\)|`([^`\n]+)`/g)) {
    let value = match[1] || match[2] || match[3];
    try {
      if (value.startsWith("file:")) value = fileURLToPath(value);
      else if (/^[a-z][a-z\d+.-]*:/i.test(value)) continue;
      else value = decodeURIComponent(value);
      refs.add(resolve(root, value));
    } catch { /* Non-file links are not delivery evidence. */ }
  }
  const files = new Map();
  for (const call of calls) {
    if (call.data?.name !== "write") continue;
    const args = typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
    if (typeof args?.file_path !== "string") continue;
    const path = resolve(root, args.file_path);
    if (!refs.has(path) || files.has(path)) continue;
    const actual = await realpath(path), rel = relative(root, actual);
    assert.ok(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../"), "Delivered artifact escaped its case workspace");
    const info = await stat(actual);
    assert.ok(info.isFile() && info.size <= 2 * 1024 * 1024, "Delivered artifact must be a bounded regular file");
    const bytes = await readFile(actual);
    files.set(path, { path, sha256: createHash("sha256").update(bytes).digest("hex"), text: bytes.toString("utf8") });
  }
  return [...files.values()];
}
