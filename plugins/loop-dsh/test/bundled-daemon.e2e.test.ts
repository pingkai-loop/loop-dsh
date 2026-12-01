import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ConfigStore, DaemonManager, loopBinaryFilename, sanitizeDaemonEnv } from "../src/index.js";
import { buildTarGz } from "./helpers/tar.js";

const binary = process.env.LOOP_HEADLESS_BIN ?? "/tmp/loop-headless";

test("packaged real Daemon starts from an empty home without binary PATH or downloads and is reused", {
  skip: !existsSync(binary) ? `Compiled headless binary not found: ${binary}` : false,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-bundled-real-"));
  const bundle = join(root, "package", "daemon");
  mkdirSync(bundle, { recursive: true });
  const archive = buildTarGz([{ name: loopBinaryFilename(), content: readFileSync(binary), mode: 0o755 }]);
  writeFileSync(join(bundle, "loop.tar.gz"), archive);
  writeFileSync(join(bundle, "manifest.json"), JSON.stringify({ schemaVersion: 1, artifacts: [{
    platform: process.platform, arch: process.arch, version: "test-real", archive: "loop.tar.gz",
    sha256: createHash("sha256").update(archive).digest("hex"),
  }] }));
  const store = new ConfigStore(join(root, "plugin"));
  const loopHome = join(root, "loop-home");
  store.configure({ loopConfigDir: loopHome, autoDownloadBinary: false });
  const options = { configStore: store, bundledDaemonDir: bundle, env: { ...process.env, PATH: "", LOOP_BINARY_PATH: undefined },
    fetchImpl: (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = new URL(String(input));
      assert.ok(url.hostname === "127.0.0.1" || url.hostname === "[::1]", "only local Daemon probes are allowed");
      return fetch(input, init);
    }) as typeof fetch };
  const manager = new DaemonManager(options);
  try {
    const first = await manager.ensureDaemonRunning();
    assert.equal(first.reused, false);
    assert.equal(first.binaryPath, join(loopHome, "bin", loopBinaryFilename()));
    assert.equal(first.receipt.pid, first.spawnedPid);
    assert.equal(first.status.attached, false, "no substitute DSH runtime is attached by provisioning");
    assert.equal(first.status.activeStreams, 0);
    // Reuse must happen even when neither a bundled archive nor a usable configured CLI remains.
    rmSync(bundle, { recursive: true });
    store.configure({ loopBinaryPath: join(root, "missing-cli") });
    const reused = await new DaemonManager(options).ensureDaemonRunning();
    assert.equal(reused.reused, true);
    assert.equal(reused.receipt.instanceId, first.receipt.instanceId);
    assert.equal(reused.receipt.pid, first.receipt.pid);
  } finally {
    await manager.stopOwnedDaemon();
    rmSync(root, { recursive: true, force: true });
  }
});

test("an externally owned compatible service Daemon is reused without a CLI and is not stopped by the plugin", {
  skip: !existsSync(binary) ? `Compiled headless binary not found: ${binary}` : false,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-service-owner-"));
  const loopHome = join(root, "loop");
  const store = new ConfigStore(join(root, "plugin"));
  store.configure({ loopConfigDir: loopHome, loopBinaryPath: join(root, "missing-cli"), autoDownloadBinary: false });
  const child = spawn(binary, ["daemon", "--owner-kind", "service"], {
    env: sanitizeDaemonEnv(process.env, loopHome), stdio: "ignore",
  });
  const exited = once(child, "exit");
  const manager = new DaemonManager({ configStore: store, env: { PATH: "" }, bundledDaemonDir: join(root, "absent-bundle") });
  try {
    const deadline = Date.now() + 15_000;
    while (!await manager.inspectRunningDaemon()) {
      assert.equal(child.exitCode, null, "isolated service-owned daemon exited before readiness");
      assert.ok(Date.now() < deadline, "isolated service-owned daemon did not become ready");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const receipt = JSON.parse(readFileSync(join(loopHome, "run/daemon.json"), "utf8"));
    assert.equal(receipt.owner.kind, "service");
    const reused = await manager.ensureDaemonRunning();
    assert.equal(reused.reused, true);
    assert.equal(reused.receipt.pid, child.pid);
    await manager.stopOwnedDaemon();
    process.kill(child.pid!, 0);
    assert.ok(await manager.inspectRunningDaemon(), "plugin disposal must preserve the externally owned service daemon");
  } finally {
    child.kill("SIGTERM"); await exited;
    rmSync(root, { recursive: true, force: true });
  }
});
