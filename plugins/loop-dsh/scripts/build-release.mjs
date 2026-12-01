import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const destination = process.argv[2];
const manifestFlag = process.argv.indexOf("--daemon-manifest");
const daemonManifestPath = manifestFlag < 0 ? undefined : process.argv[manifestFlag + 1];
const platformPackage = process.argv.includes("--platform-package");
if (!destination || !isAbsolute(destination) || !daemonManifestPath || !isAbsolute(daemonManifestPath)) {
  throw new Error("Usage: node scripts/build-release.mjs /absolute/output/dir --daemon-manifest /absolute/manifest.json [--platform-package]");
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

execFileSync("npm", ["run", "build"], { cwd: pluginRoot, stdio: "inherit" });
const { validateBundledDaemonManifest, extractLoopBinaryFromArchive, loopBinaryFilename } = await import("../dist/daemon-manager.js");
const daemonManifest = validateBundledDaemonManifest(JSON.parse(await readFile(daemonManifestPath, "utf8")));
if (platformPackage ? daemonManifest.artifacts.length !== 1 : daemonManifest.artifacts.length !== 6) {
  throw new Error(platformPackage
    ? "An explicitly scoped platform package must contain exactly one daemon artifact"
    : "Normal releases must bundle all 6 Loop Daemon platforms; use --platform-package only for a clearly scoped platform artifact");
}
if (new Set(daemonManifest.artifacts.map(artifact => artifact.version)).size !== 1) {
  throw new Error("A release must use the same Loop Daemon version on every platform");
}

await mkdir(dirname(destination), { recursive: true });
const stage = await mkdtemp(join(dirname(destination), ".loop-dsh-stage-"));
try {
  await mkdir(join(stage, "daemon"));
  for (const artifact of daemonManifest.artifacts) {
    const archivePath = join(dirname(daemonManifestPath), artifact.archive);
    if (!(await lstat(archivePath)).isFile()) throw new Error(`Daemon archive must be a regular file: ${artifact.archive}`);
    const bytes = await readFile(archivePath);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== artifact.sha256.toLowerCase()) throw new Error(`Daemon archive SHA-256 mismatch: ${artifact.archive}`);
    extractLoopBinaryFromArchive(bytes, loopBinaryFilename(artifact.platform));
    await cp(archivePath, join(stage, "daemon", artifact.archive));
  }
  await writeFile(join(stage, "daemon", "manifest.json"), JSON.stringify(daemonManifest, null, 2) + "\n");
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
  if (platformPackage) {
    pkg.os = [daemonManifest.artifacts[0].platform];
    pkg.cpu = [daemonManifest.artifacts[0].arch];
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
