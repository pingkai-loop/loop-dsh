import { cpSync } from "node:fs";
import { writeDaemonBundle } from "./helpers/daemon-bundle.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { ConfigStore } from "../src/config.js";
import { formatLocalSessionLabel, en, zh } from "../src/client.js";
import { loopPages } from "../src/navigation.js";
import { startLoopbackCallbackServer } from "../src/oauth-bootstrap.js";

const execFileAsync = promisify(execFile);
const cliEntryPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/cli.js");

test("CLI status and login against a running private daemon", async t => {
  const root = mkdtempSync(join(tmpdir(), "loop-dsh-cli-status-"));
  const stateDir = join(root, "dsh-home", "loop-dsh");
  const loopConfigDir = join(root, "loop-config");
  const store = new ConfigStore(stateDir);
  store.configure({ loopServerUrl: "https://loop.pingcap.cn", loopConfigDir });
  const fixture = writeDaemonBundle(root);
  cpSync(dirname(cliEntryPath), join(root, "package/dist"), { recursive: true });
  writeFileSync(join(root,"package/package.json"), JSON.stringify({type:"module"}));
  mkdirSync(join(loopConfigDir, "dsh-daemon/run"), { recursive: true });

  const loginRequests: Record<string, unknown>[] = [];
  const binding = { workspaceId: "ws_test", machineId: "machine", agentId: "pinned", isSuperAgent: false };
  const daemonServer = createServer(async (req, res) => {
    if (req.url === "/api/local/v1/auth/login") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      loginRequests.push(body);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body.accessToken
        ? { phase: "connected", loginId: "token-login", binding }
        : { phase: "authorizing", loginId: "browser", authorizeUrl: "https://loop.example/authorize" }));
      return;
    }
    if (req.url === "/api/local/v1/auth/login/browser") {
      res.end(JSON.stringify({ phase: "connected", binding }));
      return;
    }
    if (req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ instanceId: "ins_cli_test", draining: false }));
      return;
    }
    if (req.url === "/api/local/v1/runtimes/deepseek-harness/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          attached: true,
          protocolVersion: 1,
          hostVersion: "2.1.0",
          activeStreams: 0,
          daemonCapabilities: [
            "host-session-admission",
            "durable-local-turns",
            "local-execution-epochs",
            "machine-connect-recovery",
            "source-session-routing",
            "host-resource-catalog",
            "host-conversation-mapping",
            "host-model-selection",
            "local-http-api",
          ],
          serverConnection: {
            serverUrl: "https://loop.pingcap.cn",
            workspaceId: "ws_test",
            state: "connected",
          },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => daemonServer.listen(0, "127.0.0.1", () => resolve()));
  const { port } = daemonServer.address() as AddressInfo;
  writeFileSync(
    join(loopConfigDir, "dsh-daemon/run", "daemon.json"),
    JSON.stringify({
      schemaVersion: 1,
      desktopApiVersion: 2,
      instanceId: "ins_cli_test",
      owner: fixture.owner,
      pid: process.pid,
      baseURL: `http://127.0.0.1:${port}`,
      controlToken: "secret-control-token",
    }),
  );

  try {
    const cli = (args: string[], stdin?: string) => {
      const child = execFileAsync(process.execPath, [join(root, "package/dist/cli.js"), ...args, "--state-dir", stateDir], {
        env: { ...process.env, LOOP_ACCESS_TOKEN: "ambient-token-must-be-ignored" },
      });
      child.child.stdin!.end(stdin);
      return child;
    };
    await t.test("status reports bridgeConnected when the daemon confirms a live host", async () => {
      const { stdout } = await cli(["status"]);
      const parsed = JSON.parse(stdout);
      assert.equal(parsed.daemonRunning, true);
      assert.equal(parsed.bridgeStatus.attached, true);
      assert.equal(parsed.bridgeConnected, true);
      assert.ok(!stdout.includes("secret-control-token"));
    });
    for (const source of ["argument", "stdin"] as const) {
      await t.test(`login accepts an explicit token via ${source}`, async () => {
        const secret = "loop_at_cli_" + source;
        const result = source === "argument" ? await cli(["login", "--access-token", secret])
          : await cli(["login", "--access-token-stdin"], "  " + secret + "\n");
        assert.equal(loginRequests.at(-1)?.accessToken, secret);
        assert.equal(JSON.parse(result.stdout).binding.agentId, "pinned");
        assert.ok(!(result.stdout + result.stderr).includes(secret));
      });
    }
    await t.test("blank or conflicting token sources cannot start a login", async () => {
      const before = loginRequests.length;
      for (const args of [["--access-token", "  "], ["--access-token-stdin"], ["--access-token=", "--access-token-stdin"]]) {
        await assert.rejects(cli(["login", ...args], "  "), /blank|either/);
      }
      assert.equal(loginRequests.length, before);
    });
    await t.test("browser login ignores ambient tokens and prints the pending URL with --no-browser", async () => {
      const result = await cli(["login", "--no-browser"]);
      assert.equal(loginRequests.at(-1)?.accessToken, undefined);
      assert.match(result.stdout, /Open this URL in your browser to authorize Loop/);
      assert.match(result.stdout, /https:\/\/loop.example\/authorize/);
      assert.match(result.stdout, /"agentId": "pinned"/);
    });
  } finally {
    await new Promise<void>((resolve) => daemonServer.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("OAuth loopback callback page sets a clean title, strips query params, and localizes to Chinese", async () => {
  const zhCallback = await startLoopbackCallbackServer("state-zh", 5_000);
  try {
    const res = await fetch(`${zhCallback.redirectUri}?code=code_zh&state=state-zh`, {
      headers: { "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" },
    });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<title>Loop · DeepSeek Harness<\/title>/);
    assert.match(html, /Loop 已连接到 DeepSeek Harness/);
    assert.match(html, /history\.replaceState\(null,"","\/oauth\/callback"\)/);
    assert.equal(await zhCallback.waitForCode(), "code_zh");
  } finally {
    await zhCallback.close();
  }

  const enCallback = await startLoopbackCallbackServer("state-en", 5_000);
  try {
    const res = await fetch(`${enCallback.redirectUri}?code=code_en&state=state-en`, {
      headers: { "Accept-Language": "en-US,en;q=0.9" },
    });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<title>Loop · DeepSeek Harness<\/title>/);
    assert.match(html, /Loop connected to DeepSeek Harness/);
    assert.equal(await enCallback.waitForCode(), "code_en");
  } finally {
    await enCallback.close();
  }
});

test("Local session labels fall back cleanly from raw UUIDs and navigation labels match Loop Web", () => {
  const tZh = (key: keyof typeof en) => zh[key];
  const tEn = (key: keyof typeof en) => en[key];

  assert.equal(
    formatLocalSessionLabel({ dshSessionId: "session-062c1690-52fe-4686-b066-aa96d594ed3b", title: "" }, tZh),
    "新会话 (062c1690)",
  );
  assert.equal(
    formatLocalSessionLabel(
      { dshSessionId: "session-062c1690-52fe-4686-b066-aa96d594ed3b", title: "session-062c1690-52fe-4686-b066-aa96d594ed3b" },
      tEn,
    ),
    "New session (062c1690)",
  );
  assert.equal(
    formatLocalSessionLabel({ dshSessionId: "session-062c1690-52fe-4686-b066-aa96d594ed3b", title: "本地隐私模式测试" }, tZh),
    "本地隐私模式测试",
  );

  const drive = loopPages.find((p) => p.id === "drive");
  const experts = loopPages.find((p) => p.id === "experts");
  assert.equal(drive?.zh, "云盘");
  assert.equal(experts?.zh, "专家 · 技能");
});
