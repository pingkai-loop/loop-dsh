import { writeDaemonBundle } from "./helpers/daemon-bundle.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  ConfigStore,
  DaemonManager,
  loginAndBootstrap,
  REQUIRED_DAEMON_CAPABILITIES,
  RuntimeBridge,
} from "../src/index.js";
import { createMockHttpAttachmentRouter } from "./helpers/http-attachment-server.js";

function writeFakeReceipt(loopConfigDir: string, baseUrl: string, controlToken = "local-ctrl-tok"): void {
  mkdirSync(join(loopConfigDir, "dsh-daemon", "run"), { recursive: true });
  writeFileSync(
    join(loopConfigDir, "dsh-daemon", "run", "daemon.json"),
    JSON.stringify({
      schemaVersion: 1,
      desktopApiVersion: 2,
      owner: writeDaemonBundle(loopConfigDir).owner,
      instanceId: "inst-local-api-1",
      pid: process.pid,
      baseUrl,
      controlToken,
    }),
  );
}

test("DaemonManager.connectMachine uses POST /api/local/v1/auth/connect without spawning CLI and redacts tokens on error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-dsh-local-connect-"));
  const loopConfigDir = join(dir, "loop");
  const connectRequests: Array<{ serverUrl?: string; connectToken?: string; tokenHeader?: string }> = [];
  let failNext = false;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => {
      if (req.url === "/api/local/v1/runtimes/deepseek-harness/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            attached: false,
            activeStreams: 0,
            daemonCapabilities: [...REQUIRED_DAEMON_CAPABILITIES, "local-http-api"],
          }),
        );
        return;
      }
      if (req.url === "/api/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ instanceId: "inst-local-api-1", draining: false }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/local/v1/auth/connect") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          serverUrl?: string;
          connectToken?: string;
        };
        connectRequests.push({
          ...body,
          tokenHeader: String(req.headers["x-loop-control-token"] ?? ""),
        });
        if (failNext) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: `upstream rejected ${body.connectToken}` }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            serverId: "srv_http_1",
            serverUrl: body.serverUrl,
            workspaceId: "ws_http_1",
            machineId: "mac_http_1",
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  writeFakeReceipt(loopConfigDir, baseUrl);

  try {
    const configStore = new ConfigStore(join(dir, "state"));
    configStore.configure({ loopConfigDir });
    const manager = new DaemonManager({ bundledDaemonDir: writeDaemonBundle(loopConfigDir).dir,
      configStore,
      // Point binaryPath to a non-existent path so any accidental CLI spawn would fail immediately.
      env: { ...process.env, LOOP_BIN_PATH: join(dir, "does-not-exist-loop") },
    });

    const result = await manager.connectMachine({
      serverUrl: "https://loop.example.com",
      connectToken: "secret-connect-token-1",
    });
    assert.equal(result.reused, true);
    assert.equal(connectRequests.length, 1);
    assert.equal(connectRequests[0]?.serverUrl, "https://loop.example.com");
    assert.equal(connectRequests[0]?.connectToken, "secret-connect-token-1");
    assert.equal(connectRequests[0]?.tokenHeader, "local-ctrl-tok");

    failNext = true;
    await assert.rejects(
      manager.connectMachine({
        serverUrl: "https://loop.example.com",
        connectToken: "secret-connect-token-2",
      }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.doesNotMatch(err.message, /secret-connect-token-2/);
        assert.match(err.message, /\[redacted connect token\]/);
        return true;
      },
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loginAndBootstrap drives daemon /api/local/v1/auth/login lifecycle and cancels cleanly on abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-dsh-local-login-"));
  const loopConfigDir = join(dir, "loop");
  let phase: "authorizing" | "connecting" | "connected" | "cancelled" = "authorizing";
  let pollCount = 0;
  let cancelCalled = 0;

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => {
      if (req.url === "/api/local/v1/runtimes/deepseek-harness/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            attached: false,
            activeStreams: 0,
            daemonCapabilities: [...REQUIRED_DAEMON_CAPABILITIES, "local-http-api"],
          }),
        );
        return;
      }
      if (req.url === "/api/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ instanceId: "inst-local-api-1", draining: false }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/local/v1/auth/login") {
        const login = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.equal(Object.hasOwn(login, "agentName"), false);
        phase = "authorizing";
        pollCount = 0;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            loginId: "login_daemon_1",
            phase: "authorizing",
            authorizeUrl: "https://loop.example.com/api/v1/auth/oauth/authorize?state=daemon-1",
          }),
        );
        return;
      }
      if (req.method === "GET" && req.url === "/api/local/v1/auth/login/login_daemon_1") {
        pollCount++;
        if (phase === "authorizing" && pollCount === 1) {
          phase = "connecting";
        } else if (phase === "connecting" && pollCount >= 2) {
          phase = "connected";
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            loginId: "login_daemon_1",
            phase,
            binding:
              phase === "connected"
                ? {
                    serverUrl: "https://loop.example.com",
                    workspaceId: "ws_daemon_1",
                    workspaceName: "Daemon Workspace",
                    machineId: "mac_daemon_1",
                    machineName: "Dev Mac",
                    agentId: "agt_daemon_1",
                    agentName: "DSH Assistant",
                    displayName: "DSH Assistant",
                    memberId: "mem_agt_1",
                    ownerMemberId: "mem_owner_1",
                    isSuperAgent: true,
                  }
                : undefined,
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/api/local/v1/auth/login/login_daemon_1/cancel") {
        cancelCalled++;
        phase = "cancelled";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ loginId: "login_daemon_1", phase: "cancelled" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  writeFakeReceipt(loopConfigDir, baseUrl);

  try {
    const configStore = new ConfigStore(join(dir, "state"));
    configStore.configure({ loopConfigDir });
    const manager = new DaemonManager({ bundledDaemonDir: writeDaemonBundle(loopConfigDir).dir,  configStore });
    const phases: string[] = [];
    let seenUrl = "";

    const res = await loginAndBootstrap({
      configStore,
      daemonManager: manager,
      loopServerUrl: "https://loop.example.com",
      openBrowser: false,
      onProgress: (p) => phases.push(p),
      onAuthorizeUrl: (u) => {
        seenUrl = u;
      },
    });

    assert.equal(seenUrl, "https://loop.example.com/api/v1/auth/oauth/authorize?state=daemon-1");
    assert.deepEqual(phases, ["authorizing", "connecting"]);
    assert.equal(res.binding.workspaceId, "ws_daemon_1");
    assert.equal(res.binding.agentId, "agt_daemon_1");
    assert.equal(configStore.read().enabled, true);

    // Now test aborting mid-authorization triggers POST .../cancel
    const abort = new AbortController();
    await assert.rejects(
      loginAndBootstrap({
        configStore,
        daemonManager: manager,
        loopServerUrl: "https://loop.example.com",
        openBrowser: false,
        signal: abort.signal,
        onAuthorizeUrl: () => {
          abort.abort(new Error("User cancelled sign-in"));
        },
      }),
      /cancel/i,
    );
    assert.equal(cancelCalled, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("RuntimeBridge micro-batching preserves strict delta ordering before turn completion and recovers after unexpected SSE EOF", async () => {
  const receivedEvents: Array<{ type: string; seq?: number; text?: string }> = [];
  let sawIdle = false;
  let attachmentCount = 0;

  const router = createMockHttpAttachmentRouter({
    controlToken: "test-control-token",
    daemonInstanceId: () => "inst-batch-1",
    onAttachment: () => {
      attachmentCount++;
    },
    onFrame: (_att, frame) => {
      if (frame.type !== "session.rpc") return;
      const env = frame.envelope as {
        method?: string;
        params?: {
          status?: string;
          event?: {
            type?: string;
            seq?: number;
            data?: { chunk?: { type?: string; text?: string }; delta?: string; text?: string };
            text?: string;
            delta?: string;
          };
        };
      };
      if (env.method === "session.status" && env.params?.status === "idle") {
        sawIdle = true;
      }
      if (env.method === "session.event" && env.params?.event?.type) {
        const ev = env.params.event;
        receivedEvents.push({
          type: ev.type!,
          seq: ev.seq,
          text: ev.data?.chunk?.text ?? ev.data?.delta ?? ev.data?.text ?? ev.delta ?? ev.text,
        });
      }
    },
  });

  const server = createServer((req, res) => {
    void router.handle(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const bridge = new RuntimeBridge({
    resolveReceipt: async () => ({
      schemaVersion: 1,
      desktopApiVersion: 2,
      instanceId: "inst-batch-1",
      pid: process.pid,
      baseUrl,
      controlToken: "test-control-token",
    }),
    reconnectBaseDelayMs: 50,
    reconnectMaxDelayMs: 100,
    hostAdapter: {
      async openSession() {},
      async runTurn(req) {
        req.onAccepted?.();
        req.onInputSurfaced?.();
        for (let i = 1; i <= 5; i++) {
          req.onTextDelta(`chunk-${i}`);
        }
      },
    },
  });

  try {
    await bridge.start();
    const firstAtt = router.attachments[0]!;
    assert.ok(firstAtt);

    const sendRpc = (id: string, method: string, params: Record<string, unknown>) => {
      firstAtt.sendFrame({
        type: "session.rpc",
        streamId: "stream-batch-1",
        agentId: "agt-1",
        loopScopeKey: "agt-1:conv:scope:dm:dm_1",
        envelope: { jsonrpc: "2.0", id, method, params },
      });
    };
    sendRpc("1", "initialize", {
      agentId: "agt-1",
      loopScopeKey: "agt-1:conv:scope:dm:dm_1",
    });
    sendRpc("2", "session/open", {
      sessionId: "sess-batch-1",
      mode: "create",
    });
    sendRpc("3", "session/prompt", {
      sessionId: "sess-batch-1",
      clientInputId: "inp-1",
      contentBlocks: [{ type: "text", text: "stream fast" }],
    });

    // Wait for session.status=idle (all 5 deltas + turn/end strictly flushed before idle).
    const deadline = Date.now() + 3_000;
    while (!sawIdle && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(sawIdle, true);
    const deltas = receivedEvents.filter((e) => typeof e.text === "string" && e.text.startsWith("chunk-"));
    assert.deepEqual(
      deltas.map((e) => e.text),
      ["chunk-1", "chunk-2", "chunk-3", "chunk-4", "chunk-5"],
    );
    // Strict contiguous sequence numbers (0, 1, 2, ...) across micro-batched HTTP POSTs.
    for (let i = 0; i < receivedEvents.length; i++) {
      assert.equal(receivedEvents[i]!.seq, i);
    }

    // Simulate sudden SSE EOF -> bridge must automatically reconnect cleanly.
    firstAtt.close();
    const reconnectDeadline = Date.now() + 3_000;
    while ((attachmentCount < 2 || !bridge.isConnected) && Date.now() < reconnectDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(attachmentCount >= 2, `expected reconnect attachment, got ${attachmentCount}`);
    assert.equal(bridge.isConnected, true);
  } finally {
    await bridge.stop();
    router.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
