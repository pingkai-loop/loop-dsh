import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loopBinaryFilename } from "../../src/daemon-manager.js";
import { buildTarGz } from "./tar.js";

export function writeDaemonBundle(root: string, binary = Buffer.from("#!/bin/sh\nexit 1\n")) {
  const dir = join(root, "package", "daemon");
  mkdirSync(dir, { recursive: true });
  const archive = buildTarGz([{ name: loopBinaryFilename(), content: binary, mode: 0o755 }]);
  const sha256 = createHash("sha256").update(archive).digest("hex");
  writeFileSync(join(dir, "loop.tar.gz"), archive);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ schemaVersion: 1, artifacts: [{
    platform: process.platform, arch: process.arch, version: "test", archive: "loop.tar.gz", sha256,
  }] }));
  return { dir, owner: { kind: "cli", pid: process.pid, id: "loop-dsh:test:" + sha256 } };
}
