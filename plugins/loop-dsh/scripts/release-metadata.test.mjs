import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("public release files contain only distribution metadata and no private source references", () => {
  const releases = new URL("../../../docs/releases/", import.meta.url);
  for (const file of readdirSync(releases).filter(name => /^v.*\.(json|md)$/.test(name))) {
    const text = readFileSync(new URL(file, releases), "utf8");
    assert.doesNotMatch(text, /\b[0-9a-f]{40}\b|\bloop@[0-9a-f]{7,}|\bcommit\s+`?[0-9a-f]{7,}|\/pingkai\/loop\/(?:pulls?|commit)\//i, file);
    if (!file.endsWith("-daemon.json")) continue;
    const manifest = JSON.parse(text);
    assert.deepEqual(Object.keys(manifest).sort(), ["artifacts", "schemaVersion"], file);
    for (const entry of manifest.artifacts) {
      assert.deepEqual(Object.keys(entry).sort(), ["arch", "archive", "platform", "sha256", "version"], file);
      assert.match(entry.version, /^\d+\.\d+\.\d+$/, file);
      assert.match(entry.archive, /^loop_\d+\.\d+\.\d+_(darwin|linux|windows)_(amd64|arm64)\.tar\.(gz|zst)$/, file);
    }
  }
});
