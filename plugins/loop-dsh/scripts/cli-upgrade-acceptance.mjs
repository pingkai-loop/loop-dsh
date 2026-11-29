#!/usr/bin/env node
/** Real CLI-owned native archive upgrade in a disposable, credential-free profile.
 * DSH_GUI_ROOT, LOOP_UPGRADE_OLD_BINARY and LOOP_UPGRADE_BUNDLE_DIR are required.
 * The bundle must be an actual built plugin's daemon directory. Only the uniquely
 * created profile's receipt and verified process are stopped in cleanup; no
 * existing OS service, daily profile, Machine or workspace is accessed.
 */
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, copyFile, chmod, readFile, writeFile, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ConfigStore, DaemonManager, readDaemonReceipt, sanitizeDaemonEnv } from '../dist/index.js';
const exec = promisify(execFile);
assert.ok(process.env.DSH_GUI_ROOT && process.env.LOOP_UPGRADE_OLD_BINARY && process.env.LOOP_UPGRADE_BUNDLE_DIR);
assert.notEqual(process.platform, 'win32', 'This real-process cleanup harness currently targets POSIX');
const root = resolve(process.env.DSH_GUI_ROOT), nonce = randomUUID().slice(0, 12);
const profile = join(root, 'runtime', `cli-upgrade-${nonce}`), loopHome = join(profile, 'loop');
const managed = join(loopHome, 'bin', 'loop'), bundle = resolve(process.env.LOOP_UPGRADE_BUNDLE_DIR);
const report = { startedAt: new Date().toISOString(), profile, bundle, cases: [] }, secrets = [];
const redact = value => secrets.reduce((text, secret) => secret ? text.split(secret).join('[redacted]') : text, String(value));
const until = async (predicate, message, ms = 30000) => { const end = Date.now() + ms; while (!await predicate()) { assert.ok(Date.now() < end, message); await new Promise(r => setTimeout(r, 100)); } };
let child, log;
try {
  await mkdir(join(loopHome, 'bin'), { recursive: true, mode: 0o700 });
  await copyFile(resolve(process.env.LOOP_UPGRADE_OLD_BINARY), managed); await chmod(managed, 0o755);
  const manifest = JSON.parse(await readFile(join(bundle, 'manifest.json'), 'utf8'));
  const artifact = manifest.artifacts.find(x => x.platform === process.platform && x.arch === process.arch); assert.ok(artifact);
  assert.equal(createHash('sha256').update(await readFile(join(bundle, artifact.archive))).digest('hex'), artifact.sha256);
  report.bundledVersion = artifact.version; report.archiveSha256 = artifact.sha256;
  log = await open(join(profile, 'old-daemon.log'), 'a', 0o600);
  child = spawn(managed, ['daemon'], { env: sanitizeDaemonEnv(process.env, loopHome), stdio: ['ignore', log.fd, log.fd] });
  await until(async () => { const r = readDaemonReceipt(loopHome); if (!r) return false; try { return (await fetch(`${r.baseUrl}/api/internal/runtimes/deepseek-harness/status`, { headers: { 'X-Loop-Control-Token': r.controlToken }, signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } }, 'Isolated old CLI daemon did not become healthy');
  const before = readDaemonReceipt(loopHome); secrets.push(before.controlToken); assert.equal(before.pid, child.pid);
  const rawBefore = JSON.parse(await readFile(join(loopHome, 'run/daemon.json'), 'utf8')); assert.equal(rawBefore.owner.kind, 'cli');
  report.before = { pid: before.pid, instanceId: before.instanceId, owner: rawBefore.owner.kind };
  const store = new ConfigStore(join(profile, 'plugin')); store.configure({ loopConfigDir: loopHome, autoDownloadBinary: false });
  const manager = new DaemonManager({ configStore: store, bundledDaemonDir: bundle });
  await assert.rejects(manager.ensureDaemonRunning(), /Upgrade Loop Daemon/); process.kill(before.pid, 0);
  report.cases.push({ name: 'old-cli-daemon-refused-without-replacement-or-parallel-spawn', status: 'passed' });
  await manager.upgradeDaemon();
  const after = await manager.inspectRunningDaemon(); assert.ok(after); secrets.push(after.receipt.controlToken);
  assert.notEqual(after.receipt.pid, before.pid); assert.notEqual(after.receipt.instanceId, before.instanceId);
  await until(async () => child.exitCode !== null || child.signalCode !== null, 'Original CLI child must exit during native upgrade');
  const rawAfter = JSON.parse(await readFile(join(loopHome, 'run/daemon.json'), 'utf8')); assert.equal(rawAfter.owner.kind, 'cli');
  const version = JSON.parse((await exec(managed, ['--version', '--format', 'json'], { env: sanitizeDaemonEnv(process.env, loopHome) })).stdout);
  assert.equal(version.version, artifact.version); assert.ok(after.status.daemonCapabilities.includes('host-session-admission'));
  report.after = { pid: after.receipt.pid, instanceId: after.receipt.instanceId, owner: rawAfter.owner.kind, version: version.version, daemonCapabilities: after.status.daemonCapabilities };
  report.cases.push({ name: 'verified-universal-package-native-cli-upgrade-and-current-capable-health', status: 'passed' });
  assert.equal((await manager.ensureDaemonRunning()).reused, true); await manager.stopOwnedDaemon(); process.kill(after.receipt.pid, 0);
  assert.equal(readDaemonReceipt(loopHome).instanceId, after.receipt.instanceId);
  report.cases.push({ name: 'upgraded-cli-daemon-reused-and-preserved-on-plugin-disposal', status: 'passed' });
  await assert.rejects(readFile(join(loopHome, 'servers.yaml')), { code: 'ENOENT' });
  report.cases.push({ name: 'no-machine-credentials-or-business-service-needed', status: 'passed' });
  report.status = 'passed';
} catch (error) {
  const current = readDaemonReceipt(loopHome); if (current) secrets.push(current.controlToken);
  report.status = 'failed'; report.error = redact(error.message); process.exitCode = 1;
  if (error.stderr || error.stdout) await writeFile(join(profile, 'native-upgrade-error.log'), redact(String(error.stderr || '') + String(error.stdout || '')), { mode: 0o600 });
} finally {
  try {
    const receipt = readDaemonReceipt(loopHome);
    if (receipt) {
      secrets.push(receipt.controlToken);
      const command = (await exec('/bin/ps', ['-p', String(receipt.pid), '-o', 'command='])).stdout.trim();
      assert.ok(command === `${managed} daemon` || command === `${managed} daemon --owner-kind cli`, 'Refuse to stop a process outside this isolated CLI profile');
      process.kill(receipt.pid, 'SIGTERM');
      await until(async () => { try { process.kill(receipt.pid, 0); return false; } catch { return true; } }, 'Upgraded test CLI daemon did not exit', 15000);
    } else if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await until(async () => child.exitCode !== null || child.signalCode !== null, 'Old test child did not exit', 15000); }
    report.testDaemonStopped = true;
  } catch (error) { report.cleanupError = redact(error.message); report.status = 'failed'; process.exitCode = 1; }
  await log?.close(); report.finishedAt = new Date().toISOString();
  await mkdir(join(root, 'evidence'), { recursive: true });
  await writeFile(join(root, 'evidence', `native-cli-upgrade-${nonce}.json`), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
