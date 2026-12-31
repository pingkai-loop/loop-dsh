import { writeDaemonBundle } from "./helpers/daemon-bundle.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";

import {
  ConfigStore,
  compareDaemonVersions,
  DaemonManager,
  downloadAndInstallHeadlessBinary,
  extractLoopBinaryFromArchive,
  extractLoopBinaryFromTarGz,
  installBundledHeadlessBinary,
  loopBinaryFilename,
  normalizeCaCert,
  normalizeLoopServerUrl,
  sanitizeDaemonEnv,
  validateBundledDaemonManifest,
} from "../src/index.js";
import { extractMember } from "../src/daemon-bundle.js";
import { buildTarGz, buildTarZst } from "./helpers/tar.js";

test("normalizeLoopServerUrl validates https and loopback http URLs", () => {
  assert.equal(normalizeLoopServerUrl("https://loop.pingcap.cn/"), "https://loop.pingcap.cn");
  assert.equal(normalizeLoopServerUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080");
  assert.equal(normalizeLoopServerUrl("http://localhost:3000"), "http://localhost:3000");

  assert.throws(() => normalizeLoopServerUrl(""), /must not be empty/);
  assert.throws(() => normalizeLoopServerUrl("http://example.com"), /loopback/);
  assert.throws(() => normalizeLoopServerUrl("https://user:pass@loop.pingcap.cn"), /credentials/);
  assert.throws(() => normalizeLoopServerUrl("https://loop.pingcap.cn?foo=1"), /query/);
});

test("normalizeCaCert accepts PEM bundles and clears on empty input", () => {
  assert.equal(normalizeCaCert(""), undefined);
  assert.equal(normalizeCaCert("   \n"), undefined);
  const pem = "-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----";
  assert.equal(normalizeCaCert(`  ${pem}\n`), pem);
  assert.throws(() => normalizeCaCert("not a certificate"), /PEM certificate bundle/);
});

test("bundled daemon installs offline, preserves reuse order and fails closed on package corruption", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-bundled-"));
  try {
    const bundle = join(root, "package", "daemon");
    mkdirSync(bundle, { recursive: true });
    const binName = loopBinaryFilename();
    const bytes = Buffer.from('#!/bin/sh\necho \'{"version":"2.0.0","daemonCapabilities":["host-session-admission", "durable-local-turns", "local-execution-epochs", "machine-connect-recovery", "source-session-routing", "host-resource-catalog", "host-conversation-mapping", "host-model-selection"]}\'\n');
    const archive = buildTarGz([{ name: binName, content: bytes, mode: 0o755 }]);
    const manifest = { schemaVersion: 1, artifacts: [{ platform: process.platform, arch: process.arch,
      version: "2.0.0", archive: "loop-test.tar.gz", sha256: createHash("sha256").update(archive).digest("hex") }] };
    writeFileSync(join(bundle, "loop-test.tar.gz"), archive);
    writeFileSync(join(bundle, "manifest.json"), JSON.stringify(manifest));
    const cfg = new ConfigStore(join(root, "state"));
    cfg.configure({ loopConfigDir: join(root, "loop-home"), autoDownloadBinary: false });
    const manager = new DaemonManager({ configStore: cfg, bundledDaemonDir: bundle,
      env: { PATH: "" }, fetchImpl: async () => { throw new Error("network must not be used"); } });
    const installed = await manager.ensureBinary();
    assert.equal(installed, join(root, "loop-home", "dsh-daemon", "bin", manifest.artifacts[0]!.sha256, binName));
    assert.deepEqual(readFileSync(installed), bytes);
    if (process.platform !== "win32") assert.equal(statSync(installed).mode & 0o777, 0o755);
    writeFileSync(join(bundle, "loop-test.tar.gz"), "corrupt archive");
    await assert.rejects(manager.ensureBinary(), /SHA-256 mismatch/);
    assert.deepEqual(readFileSync(installed), bytes);
    rmSync(installed);
    await assert.rejects(manager.ensureBinary(), /SHA-256 mismatch/);
    assert.equal(existsSync(installed), false);
    assert.throws(() => installBundledHeadlessBinary(bundle, join(root, "other"), "linux", "unsupported"), /no bundled Loop Daemon/);
    assert.throws(() => validateBundledDaemonManifest({ ...manifest, artifacts: [...manifest.artifacts, ...manifest.artifacts] }), /Duplicate/);
    assert.throws(() => validateBundledDaemonManifest({ ...manifest, artifacts: [{ ...manifest.artifacts[0], archive: "../outside.tar.gz" }] }), /metadata/);
    assert.equal(installBundledHeadlessBinary(join(root, "no-package"), join(root, "unused")), null);
    const damagedPackage = join(root, "damaged-package");
    mkdirSync(damagedPackage);
    writeFileSync(join(damagedPackage, "package.json"), JSON.stringify({ loopDaemonBundle: 1 }));
    assert.throws(() => installBundledHeadlessBinary(join(damagedPackage, "daemon"), join(root, "unused")), /manifest is missing/);

    // Desktop may restore an old PATH through its login shell. A release must
    // use its verified bundle for a fresh home, never that unrelated old binary.
    const pathDir = join(root, "path");
    mkdirSync(pathDir);
    const pathBin = join(pathDir, binName);
    writeFileSync(pathBin, bytes);
    chmodSync(pathBin, 0o755);
    const withPath = new DaemonManager({ configStore: cfg, bundledDaemonDir: bundle, env: { PATH: pathDir } });
    await assert.rejects(withPath.ensureBinary(), /SHA-256 mismatch/);
    writeFileSync(join(bundle, "loop-test.tar.gz"), archive);
    assert.equal(await withPath.ensureBinary(), installed);
    rmSync(installed);
    const sourceCheckout = new DaemonManager({ configStore: cfg, bundledDaemonDir: join(root, "no-package"), env: { PATH: pathDir } });
    await assert.rejects(sourceCheckout.ensureBinary(), /Bundled Loop Daemon is missing/);
    if (process.platform !== "win32") {
      const nativeVersion = (version: string) => `#!/bin/sh\necho '{"version":"${version}"}'\n`;
      writeFileSync(installed, nativeVersion("1.9.0"), { mode: 0o755 });
      assert.equal(await withPath.ensureBinary(), installed);
      assert.deepEqual(readFileSync(installed), bytes, "an older managed CLI is updated from the verified bundle");
      for (const version of ["2.1.0", "dev"]) {
        writeFileSync(installed, nativeVersion(version), { mode: 0o755 });
        await withPath.ensureBinary();
        assert.deepEqual(readFileSync(installed), bytes);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("native daemon version comparison preserves releases newer than a packaged prerelease", () => {
  assert.equal(compareDaemonVersions("v1.9.0", "2.0.0"), -1);
  assert.equal(compareDaemonVersions("2.0.0", "2.0.0-preview.2"), 1);
  assert.equal(compareDaemonVersions("2.0.0-preview.10", "2.0.0-preview.2"), 1);
  assert.equal(compareDaemonVersions("2.0.0+abc", "v2.0.0+def"), 0);
  assert.equal(compareDaemonVersions("dev", "2.0.0"), null);
});

test("recovery reuses a native restart after an observed daemon temporarily disappears", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-restart-window-"));
  let publish: NodeJS.Timeout | undefined;
  try {
    const cfg = new ConfigStore(join(root, "state"));
    cfg.configure({ loopConfigDir: join(root, "loop"), autoDownloadBinary: false });
    const bundle = writeDaemonBundle(root);
    const path = join(root, "loop/dsh-daemon/run/daemon.json");
    mkdirSync(join(root, "loop/dsh-daemon/run"), { recursive: true });
    const receipt = { owner: bundle.owner, instanceId: "before", pid: process.pid, baseURL: "http://127.0.0.1:43210", controlToken: "control" };
    writeFileSync(path, JSON.stringify(receipt));
    const manager = new DaemonManager({ configStore: cfg, env: { PATH: "" }, bundledDaemonDir: bundle.dir, reconnectGraceMs: 1_000,
      fetchImpl: async () => Response.json({ attached: false, activeStreams: 0, daemonCapabilities: ["host-session-admission", "durable-local-turns", "local-execution-epochs", "machine-connect-recovery", "source-session-routing", "host-resource-catalog", "host-conversation-mapping", "host-model-selection"] }) });
    assert.ok(await manager.inspectRunningDaemon());
    rmSync(path);
    publish = setTimeout(() => writeFileSync(path, JSON.stringify({ ...receipt, instanceId: "after" })), 200);
    const recovered = await manager.ensureDaemonRunning();
    assert.equal(recovered.receipt.instanceId, "after");
    assert.equal(recovered.reused, true);
    assert.equal(recovered.spawnedPid, undefined);
    assert.equal(existsSync(join(root, "loop/bin/loop")), false, "recovery did not install or spawn a competitor");
  } finally {
    if (publish) clearTimeout(publish);
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundled manifest selects each of the six published Loop platform archives", () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-platforms-"));
  try {
    const artifacts = [];
    for (const platform of ["darwin", "linux", "win32"] as const) {
      for (const arch of ["x64", "arm64"] as const) {
        const archiveName = `loop-${platform}-${arch}.tar.gz`;
        const archive = buildTarGz([{ name: loopBinaryFilename(platform), content: Buffer.from(`${platform}/${arch}`), mode: 0o755 }]);
        writeFileSync(join(root, archiveName), archive);
        artifacts.push({ platform, arch, version: "platform-fixture", archive: archiveName, sha256: createHash("sha256").update(archive).digest("hex") });
      }
    }
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ schemaVersion: 1, artifacts }));
    for (const { platform, arch } of artifacts) {
      const installed = installBundledHeadlessBinary(root, join(root, `installed-${platform}-${arch}`), platform, arch);
      assert.ok(installed);
      assert.equal(readFileSync(installed, "utf8"), `${platform}/${arch}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("ConfigStore persists private configuration and session sync modes", () => {
  const workDir = mkdtempSync(join(tmpdir(), "loop-dsh-cfg-"));
  try {
    const store = new ConfigStore(join(workDir, "state"));
    const initial = store.read();
    assert.equal(initial.autoDownloadBinary, true);
    assert.deepEqual(initial.sessionSyncModes, {});

    const updated = store.configure({
      loopServerUrl: "https://loop.pingcap.cn/",
      loopConfigDir: join(workDir, "dot-loop"),
      autoDownloadBinary: false,
    });
    assert.equal(updated.loopServerUrl, "https://loop.pingcap.cn");
    assert.equal(updated.autoDownloadBinary, false);

    if (process.platform !== "win32") {
      const mode = statSync(store.configPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("sanitizeDaemonEnv strips agent runtime session variables", () => {
  const sanitized = sanitizeDaemonEnv(
    {
      PATH: "/usr/bin:/bin",
      HOME: "/Users/alice",
      LOOP_EXEC_BASE_URL: "http://127.0.0.1:43123",
      LOOP_EXEC_TOKEN_FILE: "/private/tmp/token",
      LOOP_AGENT_ID: "agt_123",
      LOOP_MCP_URL: "http://127.0.0.1:43123/mcp",
      LOOP_HARNESS_SOCKET: "/tmp/sock",
    },
    "/tmp/custom-loop-dir",
  );
  assert.equal(sanitized.PATH, "/usr/bin:/bin");
  assert.equal(sanitized.HOME, "/Users/alice");
  assert.equal(sanitized.LOOP_CONFIG_DIR, "/tmp/custom-loop-dir");
  assert.equal(sanitized.LOOP_EXEC_BASE_URL, undefined);
  assert.equal(sanitized.LOOP_EXEC_TOKEN_FILE, undefined);
  assert.equal(sanitized.LOOP_AGENT_ID, undefined);
  assert.equal(sanitized.LOOP_MCP_URL, undefined);
  assert.equal(sanitized.LOOP_HARNESS_SOCKET, undefined);
});

test("downloadAndInstallHeadlessBinary verifies SHA-256 and extracts loop binary atomically", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "loop-dsh-dl-"));
  const binName = loopBinaryFilename();
  const fakeBinPayload = Buffer.from("#!/bin/sh\necho loop-headless-2.0.0\n", "utf8");
  const archive = buildTarGz([
    { name: `loop_2.0.0/${binName}`, content: fakeBinPayload, mode: 0o755 },
  ]);
  const sha256 = createHash("sha256").update(archive).digest("hex");

  const server = createServer((req, res) => {
    if (req.url === "/artifacts/loop.tar.gz") {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      res.end(archive);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const archiveUrl = `http://127.0.0.1:${port}/artifacts/loop.tar.gz`;

  try {
    // 1. Rejects mismatched SHA-256 checksum.
    await assert.rejects(
      () =>
        downloadAndInstallHeadlessBinary(
          {
            version: "v2.0.0",
            archiveUrl,
            sha256: "0".repeat(64),
          },
          workDir,
        ),
      /SHA-256 mismatch/,
    );
    assert.equal(existsSync(join(workDir, "bin", binName)), false);

    // 2. Installs cleanly when SHA-256 matches.
    const installedPath = await downloadAndInstallHeadlessBinary(
      {
        version: "v2.0.0",
        archiveUrl,
        sha256,
      },
      workDir,
    );
    assert.equal(installedPath, join(workDir, "bin", binName));
    assert.deepEqual(readFileSync(installedPath), fakeBinPayload);

    // 3. Rejects symlink entries inside archives.
    const symlinkArchive = buildTarGz([
      { name: binName, typeFlag: "2", linkName: "/etc/passwd" },
    ]);
    assert.throws(
      () => extractLoopBinaryFromTarGz(symlinkArchive, binName),
      /regular file/,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("bundled daemon supports native node:zlib .tar.zst archives alongside .tar.gz and rejects unknown formats", () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-zstd-"));
  try {
    const bundle = join(root, "package", "daemon");
    mkdirSync(bundle, { recursive: true });
    const binName = loopBinaryFilename();
    const payload = Buffer.from("#!/bin/sh\necho loop-zstd-ok\n");
    const zstArchive = buildTarZst([{ name: binName, content: payload, mode: 0o755 }]);
    assert.deepEqual(extractLoopBinaryFromArchive(zstArchive, binName), payload);
    assert.deepEqual(extractLoopBinaryFromTarGz(zstArchive, binName), payload);

    const sha256 = createHash("sha256").update(zstArchive).digest("hex");
    const manifest = {
      schemaVersion: 1,
      artifacts: [
        {
          platform: process.platform,
          arch: process.arch,
          version: "2.1.0",
          archive: `loop_2.1.0_${process.platform}_${process.arch}.tar.zst`,
          sha256,
        },
      ],
    };
    validateBundledDaemonManifest(manifest);
    writeFileSync(join(bundle, manifest.artifacts[0]!.archive), zstArchive);
    writeFileSync(join(bundle, "manifest.json"), JSON.stringify(manifest));

    const installed = installBundledHeadlessBinary(bundle, join(root, "loop-home"));
    assert.equal(installed, join(root, "loop-home", "bin", sha256, binName));
    assert.deepEqual(readFileSync(installed!), payload);

    assert.throws(
      () => extractLoopBinaryFromArchive(Buffer.from("not-gzip-or-zstd"), binName),
      /Unsupported daemon archive format/,
    );
    assert.throws(
      () =>
        validateBundledDaemonManifest({
          schemaVersion: 1,
          artifacts: [{ ...manifest.artifacts[0]!, archive: "loop.tar.xz" }],
        }),
      /metadata/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("architecture frames extract only the requested bytes across chunks and reject incomplete data", async () => {
  const prefix = Buffer.alloc(256 * 1024 - 7, 1);
  const payload = Buffer.alloc(512 * 1024 + 33, 2);
  const frame = zstdCompressSync(Buffer.concat([prefix, payload, Buffer.alloc(256 * 1024, 3)]));
  const member = {
    offset: prefix.length, size: payload.length,
    sha256: createHash("sha256").update(payload).digest("hex"), sourceArchiveSha256: "f".repeat(64),
  };
  assert.deepEqual(await extractMember(frame, member), payload);
  await assert.rejects(extractMember(frame, { ...member, offset: prefix.length - 1 }), /SHA-256 mismatch/);
  await assert.rejects(extractMember(zstdCompressSync(prefix), member), /SHA-256 mismatch/);
  await assert.rejects(extractMember(Buffer.from("not a frame"), member));
});

test("build-release.mjs builds both universal 6-platform and --target single-platform packages with verified hashes", async () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-build-release-"));
  const buildReleaseScript = fileURLToPath(new URL("../../scripts/build-release.mjs", import.meta.url));
  const verifyArtifactHashes = (pkgDir: string) => {
    const manifestLines = readFileSync(join(pkgDir, "artifact.sha256"), "utf8").trim().split("\n");
    assert.ok(manifestLines.length > 0);
    for (const line of manifestLines) {
      const [expectedHash, relPath] = line.split("  ");
      assert.ok(expectedHash && relPath, `invalid artifact.sha256 line: ${line}`);
      const actualHash = createHash("sha256").update(readFileSync(join(pkgDir, relPath))).digest("hex");
      assert.equal(actualHash, expectedHash, `hash mismatch for ${relPath}`);
    }
  };
  try {
    const stagedDir = join(root, "staged-daemons");
    mkdirSync(stagedDir, { recursive: true });
    const artifacts = [];
    for (const platform of ["darwin", "linux", "win32"] as const) {
      for (const arch of ["x64", "arm64"] as const) {
        const archiveName = `loop_2.1.3_${platform}_${arch}.tar.zst`;
        const archive = buildTarZst([
          { name: loopBinaryFilename(platform), content: Buffer.from(`bin:${platform}/${arch}`), mode: 0o755 },
        ]);
        writeFileSync(join(stagedDir, archiveName), archive);
        artifacts.push({
          platform,
          arch,
          version: "2.1.3",
          archive: archiveName,
          sha256: createHash("sha256").update(archive).digest("hex"),
        });
      }
    }
    const sourceMeta = { repository: "https://example.test/loop", commit: "deadbeef" };
    const manifestPath = join(stagedDir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({
      schemaVersion: 1, source: sourceMeta,
      artifacts: artifacts.map(artifact => ({ ...artifact, source: sourceMeta })),
    }));

    // 1. Default universal build bundles all 6 platforms without os/cpu restriction.
    const universalDir = join(root, "out-universal");
    execFileSync(process.execPath, [buildReleaseScript, universalDir, "--daemon-manifest", manifestPath, "--skip-build"], {
      stdio: "pipe",
    });
    const universalPkg = JSON.parse(readFileSync(join(universalDir, "package.json"), "utf8"));
    assert.equal(universalPkg.loopDaemonBundle, 1);
    assert.equal(universalPkg.os, undefined);
    assert.equal(universalPkg.cpu, undefined);
    const universalManifest = JSON.parse(readFileSync(join(universalDir, "daemon", "manifest.json"), "utf8"));
    assert.equal(universalManifest.artifacts.length, 6);
    assert.deepEqual(Object.keys(universalManifest).sort(), ["artifacts", "schemaVersion"]);
    assert.ok(!JSON.stringify(universalManifest).includes(sourceMeta.commit));
    const universalBundle = join(universalDir, "daemon");
    assert.equal(universalManifest.schemaVersion, 2);
    assert.deepEqual(readdirSync(universalBundle).sort(), ["loop-arm64.bin.zst", "loop-x64.bin.zst", "manifest.json"]);
    verifyArtifactHashes(universalDir);
    for (const input of artifacts) {
      const { platform, arch } = input;
      const installed = installBundledHeadlessBinary(universalBundle, join(root, "shared"), platform, arch);
      assert.equal(installed, join(root, "shared", "bin", input.sha256, loopBinaryFilename(platform)));
      assert.equal(readFileSync(installed!, "utf8"), `bin:${platform}/${arch}`);
      const entry = universalManifest.artifacts.find((item: typeof input) => item.arch === arch && item.platform === platform);
      const bytes = await extractMember(readFileSync(join(universalBundle, entry.archive)), entry.member);
      assert.deepEqual(bytes, readFileSync(installed!));
    }

    const manager = new DaemonManager({ configStore: new ConfigStore(join(root, "state")), bundledDaemonDir: universalBundle });
    const local = artifacts.find(entry => entry.platform === process.platform && entry.arch === process.arch)!;
    const installed = await manager.ensureBinary();
    assert.equal(installed, manager.bundledBinaryPath());
    assert.equal(readFileSync(installed, "utf8"), `bin:${local.platform}/${local.arch}`);
    assert.equal(installed, installBundledHeadlessBinary(stagedDir, manager.resolveConfigDir()));
    const localEntry = universalManifest.artifacts.find((item: typeof local) =>
      item.platform === process.platform && item.arch === process.arch);
    const archive = join(universalBundle, localEntry.archive);
    const original = readFileSync(archive);
    writeFileSync(archive, original.subarray(0, original.length - 1));
    await assert.rejects(manager.ensureBinary(), /SHA-256 mismatch/);
    writeFileSync(archive, original);
    const other = join(universalBundle, process.arch === "arm64" ? "loop-x64.bin.zst" : "loop-arm64.bin.zst");
    rmSync(other);
    assert.equal(await manager.ensureBinary(), installed, "the other architecture is never read");
    localEntry.member.sha256 = "0".repeat(64);
    writeFileSync(join(universalBundle, "manifest.json"), JSON.stringify(universalManifest));
    await assert.rejects(manager.ensureBinary(), /executable SHA-256 mismatch/);
    assert.equal(readFileSync(installed, "utf8"), `bin:${local.platform}/${local.arch}`);

    for (const patch of [
      { offset: 1 }, { size: -1 }, { size: 2 ** 31 }, { size: 1.5 }, { sourceArchiveSha256: "../invalid" },
    ]) {
      const invalid = structuredClone(universalManifest);
      Object.assign(invalid.artifacts[0].member, patch);
      assert.throws(() => validateBundledDaemonManifest(invalid), /architecture group/);
    }
    for (const patch of [{ archive: "loop-x64.bin.zst" }, { sha256: "1".repeat(64) }, { member: undefined }]) {
      const invalid = structuredClone(universalManifest);
      Object.assign(invalid.artifacts[0], patch);
      assert.throws(() => validateBundledDaemonManifest(invalid), /architecture group/);
    }
    assert.throws(() => validateBundledDaemonManifest({ ...universalManifest, schemaVersion: 1 }), /metadata/);
    assert.throws(() => validateBundledDaemonManifest({ ...universalManifest, artifacts: universalManifest.artifacts.slice(1) }), /architecture group/);

    // 2. Per-platform --target builds bundle only that target's daemon and declare os/cpu.
    for (const [platform, arch] of [
      ["darwin", "arm64"],
      ["win32", "x64"],
    ] as const) {
      const target = `${platform}-${arch}`;
      const targetDir = join(root, `out-${target}`);
      execFileSync(
        process.execPath,
        [buildReleaseScript, targetDir, "--daemon-manifest", manifestPath, "--target", target, "--skip-build"],
        { stdio: "pipe" },
      );
      const pkg = JSON.parse(readFileSync(join(targetDir, "package.json"), "utf8"));
      assert.equal(pkg.loopDaemonBundle, 1);
      assert.deepEqual(pkg.os, [platform]);
      assert.deepEqual(pkg.cpu, [arch]);
      const targetManifest = JSON.parse(readFileSync(join(targetDir, "daemon", "manifest.json"), "utf8"));
      assert.equal(targetManifest.artifacts.length, 1);
      assert.equal(targetManifest.artifacts[0].platform, platform);
      assert.equal(targetManifest.artifacts[0].arch, arch);
      assert.deepEqual(targetManifest, {
        schemaVersion: 1,
        artifacts: artifacts.filter(item => item.platform === platform && item.arch === arch),
      });
      const daemonEntries = readdirSync(join(targetDir, "daemon")).sort();
      assert.deepEqual(daemonEntries, [`loop_2.1.3_${platform}_${arch}.tar.zst`, "manifest.json"]);
      verifyArtifactHashes(targetDir);

      const installed = installBundledHeadlessBinary(
        join(targetDir, "daemon"),
        join(root, `install-${target}`),
        platform,
        arch,
      );
      assert.ok(installed);
      assert.equal(readFileSync(installed, "utf8"), `bin:${platform}/${arch}`);
      assert.throws(
        () => installBundledHeadlessBinary(join(targetDir, "daemon"), join(root, `mismatch-${target}`), "linux", "arm64"),
        /loop-dsh-linux-arm64\.tgz/,
      );
    }

    // A stripped binary can still carry a revision outside Go's build info.
    const first = artifacts[0]!;
    for (const content of ["build\tvcs.revision=deadbeef", `\0${"abcd".repeat(10)}\0`]) {
      const bytes = buildTarZst([{ name: "loop", content: Buffer.from(content), mode: 0o755 }]);
      writeFileSync(join(stagedDir, first.archive), bytes);
      const artifact = { ...first, sha256: createHash("sha256").update(bytes).digest("hex") };
      writeFileSync(manifestPath, JSON.stringify({ schemaVersion: 1, artifacts: [artifact] }));
      assert.throws(() => execFileSync(process.execPath, [
        buildReleaseScript, join(root, "out-private"), "--daemon-manifest", manifestPath, "--platform-package", "--skip-build",
      ], { stdio: "pipe" }), /Daemon contains a source revision/);
      assert.ok(!existsSync(join(root, "out-private")));
    }

    // Invalid --target is rejected cleanly.
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [buildReleaseScript, join(root, "out-invalid"), "--daemon-manifest", manifestPath, "--target", "freebsd-x64", "--skip-build"],
          { stdio: "pipe" },
        ),
      /Unsupported --target/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration preserves privacy and separates private Machine identities across installations", () => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-migrate-"));
  try {
    const store = new ConfigStore(root);
    const legacyPath = join(root, "config.json");
    const legacy = { enabled: true, loopServerUrl: "https://loop.example", binding: { machineId: "desktop" },
      lastBinding: { machineId: "desktop" }, oauth: { refreshToken: "old" }, sessionSyncModes: { private: "local_only" } };
    writeFileSync(legacyPath, JSON.stringify(legacy));
    const migrated = store.write(store.read());
    assert.equal(migrated.enabled, false);
    assert.equal(migrated.loopServerUrl, legacy.loopServerUrl);
    assert.equal(migrated.sessionSyncModes.private, "local_only");
    assert.equal(migrated.binding, undefined);
    assert.equal(migrated.oauth, undefined);
    assert.equal(migrated.lastBinding, undefined);
    assert.deepEqual(JSON.parse(readFileSync(legacyPath, "utf8")), legacy);
    writeFileSync(legacyPath, "{}");
    assert.deepEqual(store.read().sessionSyncModes, migrated.sessionSyncModes);
    const id = store.machineProfileId(migrated);
    assert.equal(new ConfigStore(root).machineProfileId(migrated), id);
    const other = new ConfigStore(join(root, "second"));
    assert.notEqual(other.machineProfileId(other.read()), id);
    store.update(config => ({ ...config, enabled: true, oauth: { clientId: "private-client" } }));
    const switched = store.configure({ loopConfigDir: join(root, "replacement") });
    assert.equal(switched.enabled, false);
    assert.equal(switched.oauth, undefined);
    assert.notEqual(store.machineProfileId(switched), id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
