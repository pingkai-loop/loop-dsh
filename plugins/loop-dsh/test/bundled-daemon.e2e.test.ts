import { writeDaemonBundle } from "./helpers/daemon-bundle.js";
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
    assert.equal(first.binaryPath, manager.bundledBinaryPath());
    assert.equal(first.receipt.pid, first.spawnedPid);
    assert.equal(first.status.attached, false, "no substitute DSH runtime is attached by provisioning");
    assert.equal(first.status.activeStreams, 0);
    // Even an explicitly configured system binary cannot override the bundle.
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

test("two hosts start one packaged daemon while a foreign desktop service remains live", {
  skip: !existsSync(binary) ? `Compiled headless binary not found: ${binary}` : false,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-coexist-"));
  const foreign = join(root, "desktop"), state = join(root, "dsh");
  const store = new ConfigStore(state);
  const bundle = writeDaemonBundle(root, readFileSync(binary));
  const child = spawn(binary, ["daemon", "--owner-kind", "service"], {
    env: sanitizeDaemonEnv(process.env, foreign), stdio: "ignore",
  });
  const exited = once(child, "exit");
  const options = { configStore: store, bundledDaemonDir: bundle.dir,
    env: { ...process.env, LOOP_CONFIG_DIR: foreign, LOOP_BINARY_PATH: binary } };
  const a = new DaemonManager(options), b = new DaemonManager(options);
  try {
    const file = join(foreign, "run/daemon.json"), end = Date.now() + 20000;
    while (!existsSync(file)) {
      assert.equal(child.exitCode, null); assert.ok(Date.now() < end);
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    const before = readFileSync(file);
    // A bad explicit binary and the ambient Desktop profile are both ignored.
    store.configure({ loopBinaryPath: join(root, "unusable") });
    const [first, second] = await Promise.all([a.ensureDaemonRunning(), b.ensureDaemonRunning()]);
    assert.equal(first.receipt.instanceId, second.receipt.instanceId);
    assert.notEqual(first.receipt.pid, child.pid);
    assert.equal(first.receipt.ownerId, bundle.owner.id);
    assert.deepEqual(readFileSync(a.bundledBinaryPath()), readFileSync(binary));
    assert.deepEqual(readFileSync(file), before);
    const otherBundle = writeDaemonBundle(join(root, "different"), Buffer.from("unusable competing bundle"));
    const conflicting = new DaemonManager({ ...options, bundledDaemonDir: otherBundle.dir });
    await assert.rejects(conflicting.upgradeDaemon(), /different plugin daemon/);
    assert.equal((await a.inspectRunningDaemon())?.receipt.instanceId, first.receipt.instanceId);
    assert.equal(existsSync(conflicting.bundledBinaryPath()), false);
    await Promise.all([a.stopOwnedDaemon(), b.stopOwnedDaemon()]);
    process.kill(child.pid!, 0);
    assert.deepEqual(readFileSync(file), before);
  } finally {
    await Promise.all([a.stopOwnedDaemon(), b.stopOwnedDaemon()]);
    child.kill("SIGTERM"); await exited; rmSync(root, { recursive: true, force: true });
  }
});
