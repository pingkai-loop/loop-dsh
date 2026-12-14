import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { constants, zstdCompressSync } from "node:zlib";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SUPPORTED_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
]);

const destination = process.argv[2];
const manifestFlag = process.argv.indexOf("--daemon-manifest");
const daemonManifestPath = manifestFlag < 0 ? undefined : process.argv[manifestFlag + 1];
const targetFlag = process.argv.indexOf("--target");
const targetValue = targetFlag < 0 ? undefined : process.argv[targetFlag + 1];
const platformPackage = process.argv.includes("--platform-package");
const skipBuild = process.argv.includes("--skip-build");
if (
  !destination ||
  !isAbsolute(destination) ||
  !daemonManifestPath ||
  !isAbsolute(daemonManifestPath) ||
  (targetFlag >= 0 && !targetValue)
) {
  throw new Error(
    "Usage: node scripts/build-release.mjs /absolute/output/dir --daemon-manifest /absolute/manifest.json [--target <platform>-<arch>] [--platform-package] [--skip-build]",
  );
}
if (targetValue && !SUPPORTED_TARGETS.has(targetValue)) {
  throw new Error(
    `Unsupported --target "${targetValue}". Expected one of: ${[...SUPPORTED_TARGETS].join(", ")}`,
  );
}
const existing = await lstat(destination).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (existing) throw new Error(`Destination already exists: ${destination}`);
if (!(await lstat(daemonManifestPath)).isFile()) {
  throw new Error("Daemon manifest must be a regular file");
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(scriptDir, "..");
const repoRoot = resolve(pluginRoot, "../..");

if (skipBuild) {
  const builtManager = join(pluginRoot, "dist", "daemon-manager.js");
  const stat = await lstat(builtManager).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!stat?.isFile()) {
    throw new Error(`--skip-build requires prebuilt dist output at ${builtManager}`);
  }
} else {
  execFileSync("npm", ["run", "build"], { cwd: pluginRoot, stdio: "inherit" });
}
const { validateBundledDaemonManifest, extractLoopBinaryFromArchive, loopBinaryFilename } = await import("../dist/daemon-manager.js");
const { extractMember, groupPlatforms } = await import("../dist/daemon-bundle.js");
const rawManifest = JSON.parse(await readFile(daemonManifestPath, "utf8"));
const daemonManifest = validateBundledDaemonManifest(rawManifest);
if (daemonManifest.schemaVersion !== 1) throw new Error("Release inputs must be individual platform archives");
if (new Set(daemonManifest.artifacts.map(artifact => artifact.version)).size !== 1) {
  throw new Error("A release must use the same Loop Daemon version on every platform");
}

let selectedArtifacts;
let isPlatformScoped;
if (targetValue) {
  const [targetPlatform, targetArch] = targetValue.split("-");
  const match = daemonManifest.artifacts.find(
    (artifact) => artifact.platform === targetPlatform && artifact.arch === targetArch,
  );
  if (!match) {
    throw new Error(`Daemon manifest does not contain target ${targetValue}`);
  }
  selectedArtifacts = [match];
  isPlatformScoped = true;
} else if (platformPackage) {
  if (daemonManifest.artifacts.length !== 1) {
    throw new Error("An explicitly scoped platform package must contain exactly one daemon artifact");
  }
  selectedArtifacts = daemonManifest.artifacts;
  isPlatformScoped = true;
} else {
  if (daemonManifest.artifacts.length !== 6) {
    throw new Error("Normal releases must bundle all 6 Loop Daemon platforms; use --target <platform>-<arch> or --platform-package for a single-platform artifact");
  }
  selectedArtifacts = daemonManifest.artifacts;
  isPlatformScoped = false;
}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function readTarget(artifact) {
  const path = join(dirname(daemonManifestPath), artifact.archive);
  if (!(await lstat(path)).isFile()) throw new Error(`Daemon archive must be a regular file: ${artifact.archive}`);
  const bytes = await readFile(path);
  if (sha256(bytes) !== artifact.sha256.toLowerCase()) throw new Error(`Daemon archive SHA-256 mismatch: ${artifact.archive}`);
  const binary = extractLoopBinaryFromArchive(bytes, loopBinaryFilename(artifact.platform));
  // Go records VCS metadata in build info. A linker-injected version.Commit
  // also survives -trimpath and stripping as a separate string.
  const revision = rawManifest.source?.commit;
  if (binary.includes("vcs.revision=") || /\x00[0-9a-f]{40}\x00/i.test(binary.toString("latin1")) ||
      (typeof revision === "string" && /^[0-9a-f]{7,40}$/i.test(revision) && binary.includes(revision))) {
    throw new Error("Daemon contains a source revision. Rebuild with -buildvcs=false and omit version.Commit.");
  }
  return { bytes, binary };
}

async function writeGroup(directory, arch) {
  const archive = `loop-${arch}.bin.zst`;
  const binaries = [];
  const entries = [];
  let offset = 0;
  for (const platform of groupPlatforms) {
    const input = selectedArtifacts.find(item => item.arch === arch && item.platform === platform);
    const { binary } = await readTarget(input);
    binaries.push(binary);
    entries.push({
      platform, arch, version: input.version, archive,
      member: { offset, size: binary.length, sha256: sha256(binary), sourceArchiveSha256: input.sha256 },
    });
    offset += binary.length;
  }
  const frame = zstdCompressSync(Buffer.concat(binaries), {
    params: { [constants.ZSTD_c_compressionLevel]: 22 },
  });
  // Round-trip each target through the same streaming decoder used by the host.
  for (const entry of entries) await extractMember(frame, entry.member);
  await writeFile(join(directory, archive), frame);
  const digest = sha256(frame);
  return entries.map(item => ({ ...item, sha256: digest }));
}

await mkdir(dirname(destination), { recursive: true });
const stage = await mkdtemp(join(dirname(destination), ".loop-dsh-stage-"));
try {
  const directory = join(stage, "daemon");
  await mkdir(directory);
  const outputManifest = {
    schemaVersion: 1,
    artifacts: selectedArtifacts.map(({ platform, arch, version, archive, sha256 }) =>
      ({ platform, arch, version, archive, sha256 })),
  };
  if (isPlatformScoped) {
    const [artifact] = selectedArtifacts;
    const { bytes } = await readTarget(artifact);
    await writeFile(join(directory, artifact.archive), bytes);
  } else {
    outputManifest.schemaVersion = 2;
    outputManifest.artifacts = [];
    // Compress sequentially to bound peak memory at level 22.
    for (const arch of ["arm64", "x64"]) outputManifest.artifacts.push(...await writeGroup(directory, arch));
  }
  validateBundledDaemonManifest(outputManifest);
  await writeFile(join(stage, "daemon", "manifest.json"), JSON.stringify(outputManifest, null, 2) + "\n");
  await cp(join(pluginRoot, "dist"), join(stage, "dist"), { recursive: true });
  await cp(join(pluginRoot, "cordis.patch.yml"), join(stage, "cordis.patch.yml"));
  await cp(join(pluginRoot, "README.md"), join(stage, "README.md"));
  await cp(join(repoRoot, "LICENSE"), join(stage, "LICENSE"));
  await mkdir(join(stage, "skills", "loop-dsh"), { recursive: true });
  await cp(
    join(repoRoot, "skills", "loop-dsh", "SKILL.md"),
    join(stage, "skills", "loop-dsh", "SKILL.md"),
  );

  const pkg = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8"));
  delete pkg.devDependencies;
  delete pkg.scripts;
  pkg.loopDaemonBundle = 1;
  pkg.files = ["dist", "daemon", "cordis.patch.yml", "skills/loop-dsh/SKILL.md", "README.md", "LICENSE", "artifact.sha256"];
  if (isPlatformScoped) {
    pkg.os = [selectedArtifacts[0].platform];
    pkg.cpu = [selectedArtifacts[0].arch];
  } else {
    delete pkg.os;
    delete pkg.cpu;
  }
  await writeFile(join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");

  const hashes = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const digest = createHash("sha256").update(await readFile(fullPath)).digest("hex");
        hashes.push(`${digest}  ${relative(stage, fullPath).replaceAll("\\", "/")}`);
      } else {
        throw new Error(`Release archive cannot contain symbolic links: ${fullPath}`);
      }
    }
  }
  await walk(stage);
  hashes.sort();
  await writeFile(join(stage, "artifact.sha256"), hashes.join("\n") + "\n", "utf8");
  await cp(stage, destination, { recursive: true });
} finally {
  await rm(stage, { recursive: true, force: true });
}
