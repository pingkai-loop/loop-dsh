#!/usr/bin/env node
/** Verify an already installed final package in a new isolated Desktop profile.
 * Requires DSH_GUI_ROOT, DSH_CLEAN_PROFILE (within that root/runtime),
 * DSH_CLEAN_CDP_PORT and DSH_PLAYWRIGHT_MODULE. account.json must contain only
 * this test's synthetic account. Run again with --after-restart after a scoped
 * Desktop restart. Never targets the main Desktop or daily Loop profile.
 */
import assert from 'node:assert/strict';
import { readFile,writeFile,stat } from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
assert.ok(process.env.DSH_GUI_ROOT&&process.env.DSH_CLEAN_PROFILE&&process.env.DSH_CLEAN_CDP_PORT&&process.env.DSH_PLAYWRIGHT_MODULE);
const root=resolve(process.env.DSH_GUI_ROOT),profile=resolve(process.env.DSH_CLEAN_PROFILE),port=Number(process.env.DSH_CLEAN_CDP_PORT);
assert.ok(profile.startsWith(join(root,'runtime')+'/'));assert.notEqual(profile,join(root,'runtime'));assert.notEqual(port,33342);
const {chromium}=await import(pathToFileURL(resolve(process.env.DSH_PLAYWRIGHT_MODULE)).href);
const json=async p=>JSON.parse(await readFile(p,'utf8'));
const configPath=join(profile,'dsh/loop-dsh/config-v3.json'),reportPath=join(root,'evidence/desktop-clean-v11.json');
const restart=process.argv.includes('--after-restart');
const mainBefore=await json(join(root,'runtime/loop-home/dsh-daemon/run/daemon.json')),mainConfigBefore=await json(join(root,'runtime/dsh-home/loop-dsh/config-v3.json'));
const mainIdentity=c=>({workspaceId:c.binding.workspaceId,machineId:c.binding.machineId,agentId:c.binding.agentId});
const before=await json(configPath);assert.equal(resolve(before.loopConfigDir),join(profile,'loop'));assert.equal(before.autoDownloadBinary,false);assert.ok(!before.loopBinaryPath);
const report=restart?await json(reportPath):{startedAt:new Date().toISOString(),profile,cdpPort:port,autoDownloadBinary:false,explicitBinaryPath:false,cases:[],browserErrors:[]};
const safe=e=>String(e).replace(/([?&](?:token|code|state|launchToken|authToken)=)[^&\s]+/gi,'$1[redacted]');
const desktop=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const external = await chromium.launchPersistentContext(join(profile, 'test-browser'), { channel: 'chrome' });
try {
 const page=desktop.contexts()[0].pages().find(p=>p.url().startsWith('dsh-app:'));assert.ok(page);
 // Capture this test profile's external handoffs. Exercise the targets in our
 // standalone Chrome profile so the ten-page sweep leaves no personal tabs.
 await page.evaluate(origin => {
   const open = window.open.bind(window);
   window.loopAcceptanceTargets = [];
   window.open = (url, ...args) => {
     if (url && new URL(url, location.href).origin === origin) {
       window.loopAcceptanceTargets.push(String(url));
       return null;
     }
     return open(url, ...args);
   };
   window.restoreLoopAcceptanceOpener = () => { window.open = open; };
 }, new URL(before.loopServerUrl).origin);
 page.on('pageerror',e=>report.browserErrors.push(safe(e.message)));
 const button = name => page.getByRole('button', { name, exact: true });
 const openSettings = async () => {
   await button('Account menu').click();
   await page.getByText('Settings', { exact: true }).click();
   await button('Loop').click();
 };
 const fromPanel = !restart && process.argv.includes('--from-panel');
 if (fromPanel) await button('Tasks').click();
 else if (!await page.getByRole('dialog', { name: 'Settings' }).isVisible()) await openSettings();
 let panel = page.locator('.loop-settings');
 await panel.waitFor();
 if(!restart){
  assert.ok(!before.binding);await assert.rejects(stat(join(profile,'loop/dsh-daemon/bin')),{code:'ENOENT'});await assert.rejects(stat(join(profile,'loop/dsh-daemon/run/daemon.json')),{code:'ENOENT'});
  report.cases.push({name:'fresh-profile-no-daemon-no-installed-cli-no-binary-override',status:'passed'});
  await panel.getByRole('button',{name:'Sign in to Loop',exact:true}).click();
  const link = panel.getByRole('link', { name: 'Open authorization in browser' });
  const url = await link.getAttribute('href');
  assert.equal(new URL(before.loopServerUrl).hostname, '127.0.0.1');
  assert.equal(new URL(url).origin, new URL(before.loopServerUrl).origin);
  assert.equal(await panel.locator('iframe').count(), 0);
  assert.equal(await page.evaluate(() => window.loopAcceptanceTargets.at(-1)), url);
  const auth = await external.newPage();
  await auth.goto(url);
  const account = await json(join(profile,'account.json'));
  await auth.locator('input[name="email"]').fill(account.email);await auth.locator('input[name="password"]').fill(account.password);await auth.getByRole('button',{name:'Sign in',exact:true}).click();
  const allow=auth.getByRole('button',{name:'Allow connection',exact:true});await allow.waitFor({timeout:20000});
  const body=await auth.locator('body').innerText();assert.match(body,/Register this machine and connect a (?:standard )?Loop Agent/);assert.doesNotMatch(body,/Access\s+Read only/);
  await auth.screenshot({path:join(root,'evidence/desktop-clean-v11-consent.png'),fullPage:true});await allow.click();
  report.cases.push({name:'real-desktop-login-and-password-consent-callback',status:'passed'});
 }
 if (fromPanel) {
   await page.locator('iframe[title="Loop · Tasks"]').waitFor({ timeout: 45000 });
   await openSettings();
   panel = page.getByRole('dialog', { name: 'Settings' }).locator('.loop-settings');
 }
 await panel.getByText('● Connected',{exact:true}).waitFor({timeout:45000});
 const after=await json(configPath),receipt=await json(join(profile,'loop/dsh-daemon/run/daemon.json'));
 const status=await(await fetch(receipt.baseURL+'/api/internal/runtimes/deepseek-harness/status',{headers:{'X-Loop-Control-Token':receipt.controlToken},signal:AbortSignal.timeout(3000)})).json();
 assert.equal(status.attached,true);assert.ok(status.daemonCapabilities.includes('host-session-admission'));
 const packageRoot=join(profile,'dsh/profiles/desktop/node_modules/@pingkai/loop-dsh');
 const installedManifest=await json(join(packageRoot,'daemon/manifest.json'));assert.equal(installedManifest.artifacts.length,6);
 report.installedManifestSha256=createHash('sha256').update(await readFile(join(packageRoot,'artifact.sha256'))).digest('hex');
 report.installedPackagePath=packageRoot;
 const fingerprint=/^loop-dsh:[^:]+:([a-f0-9]{64})$/.exec(receipt.owner?.id);assert.ok(fingerprint);
 const binarySha256=createHash('sha256').update(await readFile(join(profile,'loop/dsh-daemon/bin',fingerprint[1],process.platform==='win32'?'loop.exe':'loop'))).digest('hex');
 const bundleEvidence=await json(join(root,'evidence/bundle-v11.json'));assert.equal(binarySha256,bundleEvidence.artifacts.find(x=>x.target==='darwin-arm64').binarySha256);
 const account=await json(join(profile,'account.json'));assert.ok(account.workspaces.some(w=>w.id===after.binding.workspaceId));assert.notEqual(after.binding.agentId,mainConfigBefore.binding.agentId);
 if(restart){assert.equal(receipt.pid,report.daemon.pid);assert.equal(receipt.instanceId,report.daemon.instanceId);assert.deepEqual(mainIdentity(after),report.binding);report.cases.push({name:'real-desktop-restart-reuses-same-packaged-daemon-and-identity',status:'passed'});}
 else{report.daemon={pid:receipt.pid,instanceId:receipt.instanceId,version:installedManifest.artifacts[0].version,binarySha256,daemonCapabilities:status.daemonCapabilities};report.binding=mainIdentity(after);report.cases.push({name:'final-universal-package-installs-binary-offline-and-attaches',status:'passed'});}
 const mainAfter=await json(join(root,'runtime/loop-home/dsh-daemon/run/daemon.json'));assert.equal(mainAfter.pid,mainBefore.pid);assert.equal(mainAfter.instanceId,mainBefore.instanceId);assert.deepEqual(mainIdentity(await json(join(root,'runtime/dsh-home/loop-dsh/config-v3.json'))),mainIdentity(mainConfigBefore));
 report.mainInstanceAndBindingPreserved=true;assert.equal(report.browserErrors.length,0);
 await page.screenshot({path:join(root,`evidence/desktop-clean-v11-${restart?'restart':'connected'}.png`)});
 await button('Close').click();
 for (const name of ['Tasks', 'Inbox', 'Contacts', 'Projects', 'Workflows', 'Knowledge', 'Drive', 'DataSpaces', 'Experts & Skills', 'Connectors']) {
   const frame = page.locator(`iframe[title="Loop · ${name}"]`);
   if (name === 'Tasks') {
     if (!await frame.isVisible()) await button('Tasks').click();
   } else {
     await button('More').click();
     await page.getByRole('menuitem', { name, exact: true }).click();
   }
   await frame.waitFor();
   const url = new URL(await frame.getAttribute('src'));
   assert.equal(url.origin, new URL(after.binding.serverUrl).origin);
   assert.ok(url.pathname.startsWith('/w/' + encodeURIComponent(after.binding.workspaceId) + '/'));
   const child = await (await frame.elementHandle()).contentFrame();
   await child.waitForFunction(() => location.pathname.includes('/w/') && document.body.innerText.trim().length > 20);
   const human = await child.evaluate(async () => {
     const res = await fetch('/api/v1/me', { headers: { 'X-Loop-Browser-Session': 'oauth-page' } });
     return res.ok && (await res.json()).id;
   });
   assert.equal(human, after.oauth.pageUserId);
   assert.equal(await page.evaluate(() => window.loopAcceptanceTargets.length), restart ? 0 : 1);
   report.cases.push({ name: `authenticated-panel-${name}`, status: 'passed' });
 }
 report.status='passed';
}catch(error){report.status='failed';report.error=safe(error.message);process.exitCode=1;}
finally{
 const page = desktop.contexts()[0].pages().find(p => p.url().startsWith('dsh-app:'));
 await page?.evaluate(() => window.restoreLoopAcceptanceOpener?.()).catch(() => {});
 await external.close();await desktop.close();report.finishedAt=new Date().toISOString();await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');}
console.log(JSON.stringify(report,null,2));
