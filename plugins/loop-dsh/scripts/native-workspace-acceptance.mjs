#!/usr/bin/env node
/** Real UI acceptance for the external native Loop workspace entry.
 * DSH_GUI_ROOT, DSH_PLAYWRIGHT_MODULE are required. Reads the private launch URL
 * and test account from that isolated root; never writes credentials to reports.
 * DSH_GUI_BROWSER_STATE optionally reuses a test browser's authenticated state.
 * DSH_GUI_PANELS selects comma-separated visible sidebar labels.
 * Run again with DSH_GUI_PANELS=Tasks after a coordinated real Desktop restart.
 * This verifies external Loop pages, not the retired embedded plugin panels.
 */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
assert.ok(process.env.DSH_GUI_ROOT && process.env.DSH_PLAYWRIGHT_MODULE);
const root = resolve(process.env.DSH_GUI_ROOT);
const { chromium } = await import(pathToFileURL(resolve(process.env.DSH_PLAYWRIGHT_MODULE)).href);
const config = JSON.parse(await readFile(join(root, 'runtime/dsh-home/loop-dsh/config-v3.json'), 'utf8'));
const launch = (await readFile(join(root, 'runtime/dsh-launch-url.txt'), 'utf8')).trim();
const server = new URL(config.loopServerUrl);
assert.equal(server.hostname, '127.0.0.1'); assert.equal(server.port, process.env.DSH_GUI_LOOP_PORT || '33329');
assert.equal(new URL(launch).hostname, '127.0.0.1');
const evidence = join(root, 'evidence'); await mkdir(evidence, { recursive: true });
const report = { startedAt: new Date().toISOString(), surface: 'external native Loop workspace', workspaceId: config.binding.workspaceId,
  entry: 'DSH Settings > Loop > Open Loop workspace', cases: [], browserErrors: [], failedRequests: [] };
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, storageState: process.env.DSH_GUI_BROWSER_STATE });
const scrub = text => String(text).replace(/https?:\/\/[^\s]+/g, raw => { try { const u = new URL(raw); return u.origin + u.pathname; } catch { return '[url]'; } });
context.on('page', page => {
  page.on('pageerror', error => report.browserErrors.push(scrub(error.message)));
  page.on('response', response => {
    const u = new URL(response.url());
    if (u.origin === server.origin && response.status() >= 400) report.failedRequests.push({ path: u.pathname, status: response.status() });
  });
});
try {
  const host = await context.newPage(); await host.goto(launch, { waitUntil: 'networkidle' });
  const notice = host.getByRole('button', { name: 'Continue', exact: true });
  if (await notice.isVisible()) await notice.click();
  await host.getByRole('button', { name: 'Account menu', exact: true }).click();
  await host.getByText('Settings', { exact: true }).click(); await host.getByText('Loop', { exact: true }).click();
  const link = host.locator('section[aria-label="Loop"]').getByRole('link', { name: 'Open Loop workspace', exact: true });
  await link.waitFor();
  const expected = `${server.origin}/w/${encodeURIComponent(config.binding.workspaceId)}`;
  assert.equal(await link.getAttribute('href'), expected);
  const opening = host.waitForEvent('popup'); await link.click(); const page = await opening;
  await page.waitForLoadState('networkidle');
  if (await page.locator('input[name="email"]').isVisible()) {
    const account = JSON.parse(await readFile(join(root, 'runtime/test-account.json'), 'utf8'));
    await page.locator('input[name="email"]').fill(account.email);
    await page.locator('input[name="password"]').fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  await page.getByText('All conversations, newest first', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.opener === null), true);
  report.ordinaryBrowserSession = true;
  const labels = (process.env.DSH_GUI_PANELS || 'Tasks,Projects,Knowledge,Cloud Drive,Data Spaces,Experts & Skills,Contacts,Workflows').split(',');
  for (const label of labels) {
    const entry = { label, status: 'running' }; report.cases.push(entry);
    const beforeErrors = report.browserErrors.length, beforeFailures = report.failedRequests.length;
    try {
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.waitForLoadState('networkidle');
      assert.ok(new URL(page.url()).pathname.startsWith(`/w/${config.binding.workspaceId}/`));
      entry.path = new URL(page.url()).pathname;
      entry.headings = await page.getByRole('heading').allTextContents();
      // Some native pages use a pane title instead of HTML heading elements.
      // Confirm actual body content after the persistent sidebar, then preserve
      // a full screenshot for visual acceptance rather than requiring fake h1s.
      const body = await page.locator('body').innerText();
      const sidebarEnd = body.indexOf('\nSettings\n');
      assert.ok(sidebarEnd >= 0, 'The expected workspace sidebar must be present');
      const content = body.slice(sidebarEnd + '\nSettings\n'.length).trim();
      assert.ok(content.length > 20, 'The business pane must render beyond the sidebar');
      assert.doesNotMatch(content, /Something went wrong|Unable to load|Failed to load/i);
      entry.renderedContentLength = content.length;
      assert.equal(report.browserErrors.length, beforeErrors);
      assert.equal(report.failedRequests.length, beforeFailures);
      entry.screenshot = `native-workspace-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
      await page.screenshot({ path: join(evidence, entry.screenshot), fullPage: true });
      entry.status = 'passed';
    } catch (error) { entry.status = 'failed'; entry.error = scrub(error.message); throw error; }
  }
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = scrub(error.message); process.exitCode = 1; }
finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(join(evidence, process.env.DSH_GUI_REPORT || 'native-workspace-acceptance.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
}
console.log(JSON.stringify(report, null, 2));
