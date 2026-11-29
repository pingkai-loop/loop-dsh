#!/usr/bin/env node
/** macOS-only real native service upgrade acceptance in a new isolated profile.
 * DSH_GUI_ROOT, LOOP_UPGRADE_OLD_BINARY, LOOP_UPGRADE_NEW_BINARY are required.
 * Creates exactly one unique test LaunchAgent, without any servers.yaml, Machine
 * credentials or database. It always bootouts that exact label and removes only
 * its own plist; the profile and evidence remain for review. The isolated profile
 * lives in Library/Caches because launchd cannot inherit the terminal's Documents
 * privacy permission. Never use the daily Loop profile.
 * Build the plugin before running. No fabricated daemon HTTP responses are used.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, copyFile, chmod, readFile, writeFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ConfigStore, DaemonManager, readDaemonReceipt, sanitizeDaemonEnv } from '../dist/index.js';
const exec = promisify(execFile);
assert.equal(process.platform, 'darwin', 'Real LaunchAgent acceptance requires macOS');
assert.ok(process.env.DSH_GUI_ROOT && process.env.LOOP_UPGRADE_OLD_BINARY && process.env.LOOP_UPGRADE_NEW_BINARY);
const root = resolve(process.env.DSH_GUI_ROOT);
const nonce = randomUUID().slice(0, 12), label = `cn.loop.dsh.acceptance.${nonce}`;
const profile = join(homedir(), 'Library', 'Caches', 'loop-dsh-daemon-acceptance', `service-upgrade-${nonce}`);
const bundle = join(profile, 'package', 'daemon'), staged = join(profile, 'archive-stage');
const managed = join(profile, 'loop', 'bin', 'loop'), loopHome = join(profile, 'loop');
const plist = join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
const domain = `gui/${process.getuid()}`;
const report = { startedAt: new Date().toISOString(), label, profile, cases: [] };
const secrets = [];
const redact = value => secrets.reduce((text, secret) => secret ? text.split(secret).join('[redacted]') : text, String(value));
const until = async (predicate, message, ms = 30000) => { const end = Date.now() + ms; while (!await predicate()) { assert.ok(Date.now() < end, message); await new Promise(r => setTimeout(r, 150)); } };
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
let loaded = false, wrotePlist = false;
try {
  await mkdir(join(loopHome, 'bin'), { recursive: true, mode: 0o700 });
  await mkdir(bundle, { recursive: true }); await mkdir(staged);
  await mkdir(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  await copyFile(resolve(process.env.LOOP_UPGRADE_OLD_BINARY), managed); await chmod(managed, 0o755);
  await copyFile(resolve(process.env.LOOP_UPGRADE_NEW_BINARY), join(staged, 'loop')); await chmod(join(staged, 'loop'), 0o755);
  const version = JSON.parse((await exec(join(staged, 'loop'), ['--version', '-f', 'json'], { env: sanitizeDaemonEnv(process.env, loopHome) })).stdout).version;
  const archive = `loop-${process.platform}-${process.arch}.tar.gz`;
  await exec('/usr/bin/tar', ['-czf', join(bundle, archive), '-C', staged, 'loop']);
  const sha256 = createHash('sha256').update(await readFile(join(bundle, archive))).digest('hex');
  await writeFile(join(bundle, 'manifest.json'), JSON.stringify({ schemaVersion: 1, artifacts: [{ platform: process.platform, arch: process.arch, version, archive, sha256 }] }, null, 2));
  const argumentsXml = [managed, 'daemon', '--owner-kind', 'service'].map(value => `<string>${xml(value)}</string>`).join('');
  await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${argumentsXml}</array><key>EnvironmentVariables</key><dict><key>LOOP_CONFIG_DIR</key><string>${xml(loopHome)}</string><key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>StandardOutPath</key><string>${xml(join(profile, 'service.log'))}</string><key>StandardErrorPath</key><string>${xml(join(profile, 'service.log'))}</string></dict></plist>`, { flag: 'wx', mode: 0o600 });
  wrotePlist = true;
  await exec('/bin/launchctl', ['bootstrap', domain, plist]); loaded = true;
  await until(async () => { const receipt = readDaemonReceipt(loopHome); if (!receipt) return false; try { return (await fetch(`${receipt.baseUrl}/api/internal/runtimes/deepseek-harness/status`, { headers: { 'X-Loop-Control-Token': receipt.controlToken }, signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } }, 'Test service did not become ready');
  const before = readDaemonReceipt(loopHome); assert.ok(before); secrets.push(before.controlToken);
  const rawBefore = JSON.parse(await readFile(join(loopHome, 'run/daemon.json'), 'utf8')); assert.equal(rawBefore.owner.kind, 'service');
  report.before = { pid: before.pid, instanceId: before.instanceId, owner: rawBefore.owner.kind };
  const store = new ConfigStore(join(profile, 'plugin')); store.configure({ loopConfigDir: loopHome, autoDownloadBinary: false });
  const manager = new DaemonManager({ configStore: store, bundledDaemonDir: bundle });
  await assert.rejects(manager.ensureDaemonRunning(), /Upgrade Loop Daemon/);
  process.kill(before.pid, 0); report.cases.push({ name: 'old-service-refused-without-killing-or-parallel-spawn', status: 'passed' });
  const nativeArgs = ['upgrade', '--archive-file', join(bundle, archive), '--sha256', sha256,
    '--target-version', version, '--expected-instance-id', before.instanceId];
  const wrongInstance = [...nativeArgs]; wrongInstance[wrongInstance.length - 1] = 'not-this-instance';
  await assert.rejects(exec(join(staged, 'loop'), wrongInstance, { env: sanitizeDaemonEnv(process.env, loopHome) }), error => {
    assert.match(String(error.stderr) + String(error.stdout), /daemon instance changed/i); return true;
  });
  process.kill(before.pid, 0);
  report.cases.push({ name: 'native-upgrade-refuses-replaced-instance-before-stopping-service', status: 'passed' });
  const wrongDigest = [...nativeArgs]; wrongDigest[wrongDigest.indexOf('--sha256') + 1] = '0'.repeat(64);
  await assert.rejects(exec(join(staged, 'loop'), wrongDigest, { env: sanitizeDaemonEnv(process.env, loopHome) }), error => {
    assert.match(String(error.stderr) + String(error.stdout), /local archive checksum mismatch/i); return true;
  });
  process.kill(before.pid, 0);
  assert.equal(readDaemonReceipt(loopHome).instanceId, before.instanceId);
  report.cases.push({ name: 'native-upgrade-refuses-corrupt-archive-with-original-service-intact', status: 'passed' });
  await manager.upgradeDaemon();
  const after = await manager.inspectRunningDaemon(); assert.ok(after); secrets.push(after.receipt.controlToken);
  assert.notEqual(after.receipt.instanceId, before.instanceId); assert.notEqual(after.receipt.pid, before.pid);
  const rawAfter = JSON.parse(await readFile(join(loopHome, 'run/daemon.json'), 'utf8')); assert.equal(rawAfter.owner.kind, 'service');
  const launchState = (await exec('/bin/launchctl', ['print', `${domain}/${label}`])).stdout;
  assert.match(launchState, new RegExp(`pid = ${after.receipt.pid}\\b`));
  assert.equal(createHash('sha256').update(await readFile(managed)).digest('hex'), createHash('sha256').update(await readFile(join(staged, 'loop'))).digest('hex'));
  report.after = { pid: after.receipt.pid, instanceId: after.receipt.instanceId, owner: rawAfter.owner.kind, version, daemonCapabilities: after.status.daemonCapabilities };
  report.cases.push({ name: 'verified-package-native-service-upgrade-and-capable-health', status: 'passed' });
  assert.equal((await manager.ensureDaemonRunning()).reused, true); await manager.stopOwnedDaemon(); process.kill(after.receipt.pid, 0);
  report.cases.push({ name: 'upgraded-service-reused-and-preserved-on-plugin-disposal', status: 'passed' });
  report.status = 'passed';
} catch (error) {
  const current = readDaemonReceipt(loopHome);
  if (current) { secrets.push(current.controlToken); report.failureReceipt = { pid: current.pid, instanceId: current.instanceId, baseUrl: current.baseUrl }; }
  report.status = 'failed'; report.error = redact(error.message); process.exitCode = 1;
  if (error.stderr || error.stdout) {
    report.nativeErrorLog = join(profile, 'native-upgrade-error.log');
    await writeFile(report.nativeErrorLog, redact(String(error.stderr || '') + String(error.stdout || '')), { mode: 0o600 });
  }
}
finally {
  if (loaded) {
    try {
      const last = readDaemonReceipt(loopHome);
      await exec('/bin/launchctl', ['bootout', `${domain}/${label}`]);
      if (last) await until(async () => { try { process.kill(last.pid, 0); return false; } catch { return true; } }, 'Test service process did not exit after bootout', 15000);
      report.testServiceUnloaded = true;
    } catch (error) { report.cleanupError = redact(error.message); process.exitCode = 1; report.status = 'failed'; }
  }
  if (wrotePlist) await unlink(plist);
  report.finishedAt = new Date().toISOString();
  await mkdir(join(root, 'evidence'), { recursive: true });
  await writeFile(join(root, 'evidence', `native-service-upgrade-${nonce}.json`), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
