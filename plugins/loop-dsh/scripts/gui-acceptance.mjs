#!/usr/bin/env node
/**
 * Actual Chrome + DSH + Loop OAuth acceptance, with no mocked browser/network calls.
 * Required: DSH_GUI_ROOT (isolated acceptance directory), DSH_PLAYWRIGHT_MODULE.
 * Reads runtime/test-account.json and the last launch URL in logs/dsh-web.log.
 * DSH_GUI_LAUNCH_FILE may select a private Desktop-host launch URL file;
 * set DSH_GUI_PROFILE=desktop and DSH_GUI_HOST_PORT to its isolated HTTP port.
 * Credentials stay in memory; reports contain no cookies, tokens, or passwords.
 * DSH_GUI_CASES may select relogin,workspace,cancel,invalid,disconnect,login,localization.
 * Default runs all seven, ending connected. `disconnect` clears the active local
 * binding and credentials; subsequent login must reuse the last confirmed identity.
 * Run only against the isolated ports supplied by DSH_GUI_HOST_PORT (33330) and
 * DSH_GUI_LOOP_PORT (33329). Never point this script at a daily or remote service.
 * Optional daemon-restart case sends SIGTERM only after verifying the receipt PID
 * runs this profile's packaged daemon. Coordinate with other testers.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const root = resolve(process.env.DSH_GUI_ROOT || "");
assert.ok(process.env.DSH_GUI_ROOT, "DSH_GUI_ROOT must name an isolated acceptance directory");
assert.ok(process.env.DSH_PLAYWRIGHT_MODULE, "DSH_PLAYWRIGHT_MODULE must name Playwright's index.mjs");
const { chromium } = await import(pathToFileURL(resolve(process.env.DSH_PLAYWRIGHT_MODULE)).href);
const hostPort = process.env.DSH_GUI_HOST_PORT || "33330";
const loopPort = process.env.DSH_GUI_LOOP_PORT || "33329";
const loopUrl = `http://127.0.0.1:${loopPort}`;
const evidence = join(root, "evidence");
await mkdir(evidence, { recursive: true });
const account = JSON.parse(await readFile(join(root, "runtime/test-account.json"), "utf8"));
assert.ok(account.email && account.password, "Isolated test account must have email/password");
const log = process.env.DSH_GUI_LAUNCH_FILE ? "" : await readFile(join(root, "logs/dsh-web.log"), "utf8");
const launchUrl = process.env.DSH_GUI_LAUNCH_FILE
  ? (await readFile(resolve(process.env.DSH_GUI_LAUNCH_FILE), "utf8")).trim()
  : [...log.matchAll(/dsh web: (http[^\s]+)/g)].at(-1)?.[1];
assert.ok(launchUrl, "No DSH launch URL found");
const parsedLaunch = new URL(launchUrl);
assert.equal(parsedLaunch.hostname, "127.0.0.1");
assert.equal(parsedLaunch.port, hostPort);
const configPath = join(root, "runtime/dsh-home/loop-dsh/config-v3.json");
const readConfig = async () => JSON.parse(await readFile(configPath, "utf8"));
const baseline = await readConfig();
assert.equal(baseline.loopServerUrl, loopUrl, "Refuse to operate on a different Loop service");
const secrets = [account.password, account.session, baseline.oauth?.refreshToken,
  ...parsedLaunch.searchParams.values()].filter(value => typeof value === "string" && value.length > 8);
const redact = value => {
  let text = String(value);
  for (const secret of secrets) text = text.split(secret).join("[redacted]");
  return text.replace(/([?&](?:token|code|state|launchToken|authToken)=)[^&\s]+/gi, "$1[redacted]");
};
const identity = config => config.binding ? {
  workspaceId: config.binding.workspaceId, machineId: config.binding.machineId,
  agentId: config.binding.agentId, isSuperAgent: config.binding.isSuperAgent,
} : null;
const cases = (process.env.DSH_GUI_CASES || "relogin,workspace,cancel,invalid,disconnect,login,localization").split(",").filter(Boolean);
const report = { startedAt: new Date().toISOString(), hostPort, loopPort, cases: [], browserErrors: [], initialBinding: identity({ binding: baseline.lastBinding ?? baseline.binding }) };
const profile = process.env.DSH_GUI_PROFILE || "web";
assert.ok(["web", "desktop"].includes(profile), "Unsupported GUI profile");
report.profile = profile;
const packagePath = join(root, "runtime/dsh-home/profiles", profile, "node_modules/@pingkai/loop-dsh");
const clientPath = join(packagePath, "dist/client.js");
report.clientSha256 = createHash("sha256").update(await readFile(clientPath)).digest("hex");
report.pluginArtifactSha256 = createHash("sha256").update(await readFile(join(packagePath, "artifact.sha256"))).digest("hex");
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "en-US" });
const page = await context.newPage();
context.on("page", child => child.on("pageerror", error => report.browserErrors.push(redact(error.message))));
page.on("pageerror", error => report.browserErrors.push(redact(error.message)));
page.setDefaultTimeout(15_000);
const panel = page.locator('section[aria-label="Loop"]');
const status = panel.getByRole("status").first();
const screenshot = async name => {
  const filename = `gui-${name}.png`;
  await page.screenshot({ path: join(evidence, filename), fullPage: true });
  return filename;
};
const until = async (predicate, label, timeout = 30_000) => {
  const deadline = Date.now() + timeout;
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, `Timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
};
const connected = async () => until(async () => /^●\s+Connected$/.test((await status.innerText()).trim()), "DSH runtime visibly connected");
const clickLogin = async () => {
  const change = panel.getByRole("button", { name: "Change server", exact: true });
  if (await change.isVisible() && await change.isEnabled()) await change.click();
  const event = page.waitForEvent("popup");
  await panel.getByRole("button", { name: /^(Sign in to Loop|Sign in to the new server)$/ }).click();
  const popup = await event;
  await popup.waitForURL(url => url.origin === loopUrl, { timeout: 15_000 });
  return popup;
};
const authorize = async popup => {
  const email = popup.locator('input[name="email"]');
  const allow = popup.getByRole("button", { name: "Allow connection", exact: true });
  await until(async () => await email.isVisible() || await allow.isVisible(), "sign-in or consent screen");
  if (await email.isVisible()) {
    await email.fill(account.email);
    await popup.locator('input[name="password"]').fill(account.password);
    await popup.getByRole("button", { name: "Sign in", exact: true }).click();
    await allow.waitFor({ timeout: 20_000 });
    report.passwordLoginExercised = true;
  }
  const consent = await popup.locator("body").innerText();
  assert.match(consent, /register this machine/i);
  assert.match(consent, /Choose workspace/);
  assert.match(consent, /Register this machine and connect a (?:standard )?Loop Agent/);
  assert.doesNotMatch(consent, /Access\s+Read only/);
  const filename = `gui-consent-${report.cases.length + 1}.png`;
  await popup.screenshot({ path: join(evidence, filename), fullPage: true });
  await allow.click();
  await popup.getByRole("heading", { name: /^(Connected to Loop|Loop connected to DeepSeek Harness)$/ }).waitFor({ timeout: 20_000 });
  await connected();
  await popup.close();
  return filename;
};

try {
  await page.goto(launchUrl, { waitUntil: "domcontentloaded" });
  const continueButton = page.getByRole("button", { name: "Continue", exact: true });
  await Promise.race([continueButton.waitFor(), page.getByRole("button", { name: "Account menu", exact: true }).waitFor()]);
  if (await continueButton.isVisible()) await continueButton.click();
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByText("Settings", { exact: true }).click();
  await page.getByText("Loop", { exact: true }).click();
  await panel.waitFor();
  await until(async () => !(await status.innerText()).includes("Loading"), "Loop settings loaded");
  for (const name of cases) {
    const started = Date.now();
    const result = { name, status: "running" };
    report.cases.push(result);
    try {
      if (name === "relogin" || name === "login") {
        const current = await readConfig();
        const before = identity({ binding: current.lastBinding ?? current.binding });
        if (name === "relogin") assert.ok(before, "relogin requires an existing binding");
        const popup = await clickLogin();
        result.consentScreenshot = await authorize(popup);
        const after = identity(await readConfig());
        assert.equal(after?.isSuperAgent, true);
        if (name === "relogin") assert.deepEqual(after, before, "Reauthorization must reuse Machine and Super Agent");
        if (name === "login" && report.initialBinding) assert.deepEqual(after, report.initialBinding, "Sign-out/sign-in must preserve the confirmed Machine and Super Agent");
        result.binding = after;
        result.screenshot = await screenshot(name);
      } else if (name === "workspace") {
        await connected();
        const config = await readConfig();
        const link = panel.getByRole("link", { name: "Open Loop workspace", exact: true });
        const target = `${config.loopServerUrl.replace(/\/+$/, "")}/w/${encodeURIComponent(config.binding.workspaceId)}`;
        assert.equal(await link.getAttribute("href"), target);
        assert.equal(await link.getAttribute("target"), "_blank");
        assert.match(await link.getAttribute("rel"), /noopener/);
        assert.equal(new URL(target).search, "");
        const opening = page.waitForEvent("popup");
        await link.click();
        const workspace = await opening;
        try {
          await workspace.waitForURL(url => url.origin === loopUrl && url.pathname.startsWith(`/w/${encodeURIComponent(config.binding.workspaceId)}`));
          result.openedPath = new URL(workspace.url()).pathname;
          const tasks = workspace.getByRole("button", { name: "Tasks", exact: true });
          const email = workspace.locator('input[name="email"]');
          await Promise.race([tasks.waitFor(), email.waitFor()]);
          if (await email.isVisible()) {
            await email.fill(account.email);
            await workspace.locator('input[name="password"]').fill(account.password);
            await workspace.getByRole("button", { name: "Sign in", exact: true }).click();
          }
          await tasks.waitFor({ timeout: 20_000 });
          assert.equal(await workspace.evaluate(() => window.opener === null), true);
          result.workspaceId = config.binding.workspaceId;
          result.screenshot = "gui-workspace.png";
          await workspace.screenshot({ path: join(evidence, result.screenshot), fullPage: true });
        } catch (error) {
          result.workspaceText = redact((await workspace.locator("body").innerText()).slice(0, 6000));
          await workspace.screenshot({ path: join(evidence, "gui-workspace-content-failed.png"), fullPage: true });
          throw error;
        } finally { await workspace.close(); }
      } else if (name === "cancel") {
        const before = identity(await readConfig());
        const popup = await clickLogin();
        await panel.getByRole("button", { name: "Cancel sign-in", exact: true }).click();
        await panel.getByRole("button", { name: "Cancel sign-in", exact: true }).waitFor({ state: "hidden" });
        await until(async () => await panel.getByRole("button", {name:/^(Change server|Sign in to the new server|Sign in to Loop)$/}).first().isVisible(), "sign-in available after cancel");
        assert.deepEqual(identity(await readConfig()), before);
        assert.equal(await panel.getByRole("alert").count(), 0, "Cancellation must not display a login error");
        await popup.close();
        result.screenshot = await screenshot(name);
      } else if (name === "invalid") {
        const before = await readConfig();
        const change = panel.getByRole("button", { name: "Change server", exact: true });
        if (await change.isVisible() && await change.isEnabled()) await change.click();
        await panel.getByLabel("Loop server", { exact: true }).fill("http://127.invalid.example");
        await panel.getByRole("button", { name: /^(Sign in to Loop|Sign in to the new server)$/ }).click();
        await panel.getByRole("alert").waitFor();
        assert.match(await panel.getByRole("alert").innerText(), /only for loopback/);
        const after = await readConfig();
        assert.equal(after.loopServerUrl, before.loopServerUrl);
        assert.deepEqual(identity(after), identity(before));
        result.screenshot = await screenshot(name);
        await panel.getByRole("button", {name:"Back",exact:true}).click();
      } else if (name === "disconnect") {
        await panel.getByRole("button", { name: "Disconnect", exact: true }).click();
        await panel.getByRole("button", {name:"Keep connected",exact:true}).waitFor();
        await panel.getByRole("button", {name:"Disconnect",exact:true}).click();
        await until(async () => /^[○●]\s+Not connected$/.test((await status.innerText()).trim()), "disconnected status");
        const after = await readConfig();
        assert.equal(after.enabled, false);
        assert.equal(after.oauth, undefined);
        assert.equal(after.binding, undefined);
        assert.deepEqual(identity({ binding: after.lastBinding }), report.initialBinding);
        await panel.getByRole("button", {name:"Sign in to Loop",exact:true}).waitFor();
        await readFile(join(root, "runtime/loop-home/dsh-daemon/servers.yaml"));
        const receipt = JSON.parse(await readFile(join(root, "runtime/loop-home/dsh-daemon/run/daemon.json"), "utf8"));
        process.kill(receipt.pid, 0);
        result.sharedDaemonPreserved = true;
        const workspace = await context.newPage();
        try {
          await workspace.goto(`${loopUrl}/w/${encodeURIComponent(report.initialBinding.workspaceId)}`, { waitUntil: "domcontentloaded" });
          await workspace.getByRole("button", { name: "Tasks", exact: true }).waitFor({ timeout: 20_000 });
          result.sharedBrowserSessionPreserved = true;
        } finally { await workspace.close(); }
        result.screenshot = await screenshot(name);
      } else if (name === "localization") {
        const localized = await browser.newPage({ locale: "zh-CN", viewport: { width: 980, height: 850 } });
        localized.on("pageerror", error => report.browserErrors.push(redact(error.message)));
        try {
          await localized.goto(launchUrl, { waitUntil: "domcontentloaded" });
          const proceed = localized.getByRole("button", { name: /^(Continue|继续)$/ });
          await Promise.race([proceed.waitFor(), localized.getByRole("button", { name: "账号菜单", exact: true }).waitFor()]);
          if (await proceed.isVisible()) await proceed.click();
          await localized.getByRole("button", { name: "账号菜单", exact: true }).click();
          await localized.getByText("设置", { exact: true }).click();
          await localized.getByText("Loop", { exact: true }).click();
          const translated = localized.locator('section[aria-label="Loop"]');
          await translated.getByRole("button", { name: "更换服务", exact: true }).waitFor();
          await translated.getByRole("button", { name: "断开连接", exact: true }).waitFor();
          assert.match(await translated.innerText(), /工作区里的会话自动同步到对应的 Loop 频道/);
          const dimensions = await translated.evaluate(node => ({ clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }));
          assert.ok(dimensions.scrollWidth <= dimensions.clientWidth + 1, "Loop settings overflow the narrow viewport");
          result.screenshot = "gui-chinese-narrow.png";
          await localized.screenshot({ path: join(evidence, result.screenshot), fullPage: true });
        } finally { await localized.close(); }
      } else if (name === "daemon-restart") {
        const receiptPath = join(root, "runtime/loop-home/dsh-daemon/run/daemon.json");
        const old = JSON.parse(await readFile(receiptPath, "utf8"));
        assert.ok(Number.isInteger(old.pid) && old.pid > 1);
        const command = (await promisify(execFile)("ps", ["-p", String(old.pid), "-o", "command="])).stdout;
        const owner = /^loop-dsh:[^:]+:([0-9a-f]{64})$/.exec(old.owner?.id ?? "");
        assert.ok(owner && old.owner.kind === "cli" && old.owner.pid === old.pid, "Expected a plugin-owned receipt");
        const expectedBinary = join(root, "runtime/loop-home/dsh-daemon/bin", owner[1], "loop");
        assert.ok(command.startsWith(expectedBinary + " daemon "), "Receipt process is not this isolated Loop daemon");
        process.kill(old.pid, "SIGTERM");
        await until(async () => {
          try {
            const next = JSON.parse(await readFile(receiptPath, "utf8"));
            return next.pid !== old.pid && next.instanceId !== old.instanceId;
          } catch { return false; }
        }, "host restarts its isolated daemon", 45_000);
        await connected();
        result.recoveredWithoutUserAction = true;
        result.screenshot = await screenshot(name);
      } else throw new Error(`Unknown GUI case: ${name}`);
      result.status = "passed";
      result.elapsedMs = Date.now() - started;
      process.stdout.write(`${name}: passed\n`);
    } catch (error) {
      result.status = "failed";
      result.error = redact(error instanceof Error ? error.stack : error);
      result.screenshot = await screenshot(`${name}-failed`).catch(() => undefined);
      throw error;
    }
  }
  report.finalBinding = identity(await readConfig());
  report.browserErrors = [...new Set(report.browserErrors)];
  assert.deepEqual(report.browserErrors, [], "Browser JavaScript errors");
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = redact(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
  process.stderr.write(`${redact(error instanceof Error ? error.message : error)}\n`);
} finally {
  if (report.status === "failed") {
    const cancel = panel.getByRole("button", { name: "Cancel sign-in", exact: true });
    if (await cancel.isVisible().catch(() => false)) await cancel.click({ timeout: 3_000 }).catch(() => {});
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(join(evidence, "gui-acceptance.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  await chmod(join(evidence, "gui-acceptance.json"), 0o600);
  await browser.close();
}
