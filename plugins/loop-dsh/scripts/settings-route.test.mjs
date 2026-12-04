import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";

for (const hotEnable of [false, true]) {
  const activation = hotEnable ? "when enabled on a running host" : "at startup";
  test(`the Web profile registers the owner-only Settings route ${activation}`, {
    skip: !process.env.DSH_CLI_BIN && "Set DSH_CLI_BIN to the supported DSH executable",
    timeout: 60_000,
  }, t => checkSettingsRoute(t, hotEnable));
}

async function checkSettingsRoute(t, hotEnable) {
  const root = await mkdtemp(join(tmpdir(), "loop-settings-route-"));
  let host;
  let exited;
  t.after(async () => {
    host?.kill();
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  const profile = join(root, "profiles", "web");
  const scope = join(profile, "node_modules", "@pingkai");
  await mkdir(scope, { recursive: true });
  const plugin = fileURLToPath(new URL("../", import.meta.url));
  await symlink(plugin, join(scope, "loop-dsh"), "junction");
  const bundles = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"];
  if (!hotEnable) bundles.push("@pingkai/loop-dsh");
  await writeFile(join(profile, "package.json"), JSON.stringify({
    name: "loop-settings-route-test", private: true,
    dependencies: { "@pingkai/loop-dsh": "file:" + plugin },
    dsh: { profile: { bundles } },
  }));
  await writeFile(join(profile, "cordis.yml"), "[]\n");
  host = spawn(process.env.DSH_CLI_BIN, ["web", "--no-open", "--host", "127.0.0.1", "--port", "0"], {
    env: { ...process.env, DSH_HOME: root, LOOP_DSH_STATE_DIR: join(root, "state"), LOOP_CONFIG_DIR: join(root, "loop") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  exited = once(host, "close");
  const launched = new Promise(resolve => {
    for (const pipe of [host.stdout, host.stderr]) {
      createInterface({ input: pipe }).on("line", line => {
        const match = line.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\S*)/);
        if (match) resolve(new URL(match[1]));
      });
    }
  });
  const launch = await Promise.race([launched, exited.then(() => { throw new Error("DSH exited before readiness"); })]);
  const status = cookie => fetch(new URL("/loop-dsh/status", launch), {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "client-request", rpcId: "settings-check", method: "status", payload: {} }),
  });
  const exchange = await fetch(launch, { redirect: "manual" });
  assert.equal(exchange.status, 303);
  const cookie = exchange.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie, "host must issue an owner cookie");
  if (hotEnable) {
    const method = "pluginManager/setBundleEnabled";
    const enable = await fetch(new URL(`/api/${method}`, launch), {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        type: "client-request", rpcId: "enable-loop", method,
        payload: { args: { name: "@pingkai/loop-dsh", enabled: true } },
      }),
    });
    const { result } = await enable.json();
    assert.equal(result.value?.application, "applied", JSON.stringify(result));
    assert.equal(result.value.changed, true);
  }
  const anonymous = await status("");
  assert.equal(anonymous.status, 401);
  const response = await status(cookie);
  assert.equal(response.status, 200);
  const { rpcId, result } = await response.json();
  assert.equal(rpcId, "settings-check");
  assert.equal(result.ok, true);
  assert.equal(result.value.login.phase, "idle");
}
