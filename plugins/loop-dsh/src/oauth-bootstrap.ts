import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";

import {
  type ConfigStore,
  type LoopDaemonArtifact,
  type LoopDshBinding,
  normalizeLoopServerUrl,
} from "./config.js";
import {
  DaemonUpgradeRequired,
  type DaemonManager,
  type EnsureDaemonResult,
  normalizeDaemonBaseUrl,
} from "./daemon-manager.js";

export const OAUTH_BOOTSTRAP_SCOPE = "loop.machine.bootstrap offline_access";

export interface OAuthMachineSummary {
  id: string;
  name: string;
  status: string;
  hostname?: string;
  os?: string;
  daemonVersion?: string;
  runtimes?: string[];
}

export interface OAuthAgentView {
  id: string;
  memberId: string;
  name: string;
  displayName?: string;
  machineId?: string;
  runtime: string;
  sessionMode: string;
  isSuperAgent: boolean;
}

export interface OAuthBootstrapContextResponse {
  serverUrl: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  userId: string;
  memberId: string;
  machines: OAuthMachineSummary[];
  agents: OAuthAgentView[];
  daemonArtifact?: LoopDaemonArtifact;
}

export interface OAuthBootstrapResponse {
  serverUrl: string;
  workspaceId: string;
  machine: {
    id: string;
    name: string;
    connectToken: string;
  };
  agent: OAuthAgentView;
  daemonArtifact?: LoopDaemonArtifact;
}

export interface LoginAndBootstrapOptions {
  configStore: ConfigStore;
  daemonManager: DaemonManager;
  loopServerUrl?: string;
  accessToken?: string;
  machineName?: string;
  existingMachineId?: string;
  agentName?: string;
  existingAgentId?: string;
  isSuperAgent?: boolean;
  workDir?: string;
  callbackTimeoutMs?: number;
  openBrowser?: boolean;
  requestPageSession?: boolean;
  onAuthorizeUrl?: (authorizeUrl: string) => void | Promise<void>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (phase: "authorizing" | "connecting") => void;
}

export interface LoginAndBootstrapResult {
  binding: LoopDshBinding;
  daemon: EnsureDaemonResult;
  daemonArtifact?: LoopDaemonArtifact;
}

export function normalizeHostPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { os: string; arch: string } {
  const osName =
    platform === "darwin"
      ? "darwin"
      : platform === "win32"
        ? "windows"
        : "linux";
  const archName =
    arch === "arm64"
      ? "arm64"
      : arch === "x64" || arch === "amd64"
        ? "amd64"
        : arch;
  return { os: osName, arch: archName };
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export async function openUrlInBrowser(url: string): Promise<void> {
  let child;
  if (process.platform === "darwin") {
    child = spawn("open", [url], { detached: true, stdio: "ignore" });
  } else if (process.platform === "win32") {
    child = spawn("rundll32", ["url.dll,FileProtocolHandler", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
  }
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

interface CallbackHandle {
  redirectUri: string;
  waitForCode: () => Promise<string>;
  close: () => Promise<void>;
}

export async function startLoopbackCallbackServer(
  expectedState: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CallbackHandle> {
  signal?.throwIfAborted();
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  let settled = false;

  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  // Registration / an async browser callback may still be pending when the timer fires.
  void codePromise.catch(() => {});

  // Browsers share loopback cookies across ports. Ignore those cookies, but
  // allow a bounded 64 KiB header budget so existing local apps cannot break login.
  const server = createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (requestUrl.pathname !== "/oauth/callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      const returnedState = requestUrl.searchParams.get("state") ?? "";
      const errorCode = requestUrl.searchParams.get("error");
      const errorDescription = requestUrl.searchParams.get("error_description");
      const code = requestUrl.searchParams.get("code") ?? "";

      if (returnedState !== expectedState) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<h1>Invalid OAuth state</h1><p>You may close this window.</p>");
        // An unrelated stale browser tab must not cancel the current login.
        return;
      }

      const preferZh = /\bzh\b/i.test(String(req.headers["accept-language"] ?? ""));
      const renderCallbackHtml = (title: string, heading: string, body: string) =>
        `<!doctype html><html lang="${preferZh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><title>${title}</title></head>` +
        `<body style="font-family:system-ui,sans-serif;padding:2rem;max-width:520px;margin:0 auto;line-height:1.6">` +
        `<h2>${heading}</h2><p>${body}</p>` +
        `<script>try{history.replaceState(null,"","/oauth/callback")}catch{}</script></body></html>`;

      if (errorCode) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          preferZh
            ? renderCallbackHtml("Loop 授权已取消", "Loop 授权已取消", "你可以关闭此窗口并返回 DeepSeek Harness。")
            : renderCallbackHtml("Loop authorization cancelled", "Loop authorization cancelled", "You may close this window."),
        );
        if (!settled) {
          settled = true;
          rejectCode(
            new Error(
              `OAuth authorization failed (${errorCode})${errorDescription ? `: ${errorDescription}` : ""}`,
            ),
          );
        }
        return;
      }

      if (!code) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          preferZh
            ? renderCallbackHtml("缺少授权码", "缺少授权码", "请返回 DeepSeek Harness 重新发起登录。")
            : renderCallbackHtml("Missing authorization code", "Missing authorization code", "You may close this window."),
        );
        if (!settled) {
          settled = true;
          rejectCode(new Error("OAuth callback missing code parameter"));
        }
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        preferZh
          ? renderCallbackHtml(
              "Loop · DeepSeek Harness",
              "Loop 已连接到 DeepSeek Harness",
              "正在完成本地守护进程与运行时配置，你可以关闭此窗口并返回 DeepSeek Harness。",
            )
          : renderCallbackHtml(
              "Loop · DeepSeek Harness",
              "Loop connected to DeepSeek Harness",
              "Finishing local daemon and runtime setup. You can close this window.",
            ),
      );
      if (!settled) {
        settled = true;
        resolveCode(code);
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        rejectCode(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${address.port}/oauth/callback`;

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectCode(new Error(`Timed out after ${timeoutMs}ms waiting for OAuth browser callback`));
    }
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => {
    if (!settled) { settled = true; rejectCode(new Error("Loop authorization cancelled")); }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();

  const close = async (): Promise<void> => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return {
    redirectUri,
    waitForCode: async () => {
      try {
        return await codePromise;
      } finally {
        await close();
      }
    },
    close,
  };
}

interface DaemonLoginView {
  loginId?: string;
  phase: string;
  authorizeUrl?: string;
  binding?: LoopDshBinding;
  error?: string;
}

async function readLoginJson<T>(response: Response, operation: string, sensitive: boolean): Promise<T> {
  if (!response.ok) {
    // Upstream error bodies may include the submitted credentials.
    const detail = sensitive ? "" : ": " + await response.text();
    throw new Error(`${operation} failed (${response.status})${detail}`);
  }
  try {
    return await response.json() as T;
  } catch {
    throw new Error(`${operation} returned invalid JSON`);
  }
}

async function authorizeInBrowser(
  options: LoginAndBootstrapOptions, serverUrl: string, hostName: string, fetchImpl: typeof fetch, signal: AbortSignal,
) {
  const state = randomBytes(24).toString("base64url");
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const callbackServer = await startLoopbackCallbackServer(state, options.callbackTimeoutMs ?? 180_000, signal);
  const resource = `${serverUrl}/api/v1/auth/oauth/bootstrap`;

  try {
    // 1. Dynamic OAuth public client registration (RFC 7591 / RFC 8252).
    const registerRes = await fetchImpl(`${serverUrl}/api/v1/auth/oauth/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_name: "Loop for DeepSeek Harness",
        redirect_uris: [callbackServer.redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    if (!registerRes.ok) {
      const errText = await registerRes.text();
      throw new Error(`OAuth client registration failed (${registerRes.status}): ${errText}`);
    }
    const registeredClient = (await registerRes.json()) as { client_id: string };
    const clientId = registeredClient.client_id;
    if (!clientId) {
      throw new Error("OAuth client registration returned an empty client_id");
    }

    // 2. Build browser authorization URL & launch consent flow.
    const authorizeUrl = new URL(`${serverUrl}/api/v1/auth/oauth/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", callbackServer.redirectUri);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("scope", OAUTH_BOOTSTRAP_SCOPE);
    authorizeUrl.searchParams.set("resource", resource);
    authorizeUrl.searchParams.set("device_label", hostName);
    authorizeUrl.searchParams.set("host_source", "dsh");
    if (options.requestPageSession) authorizeUrl.searchParams.set("page_session", "1");

    if (options.onAuthorizeUrl) {
      options.onProgress?.("authorizing");
      await options.onAuthorizeUrl(authorizeUrl.toString());
    } else if (options.openBrowser !== false) {
      await openUrlInBrowser(authorizeUrl.toString());
    }

    // 3. Wait for authorization code from loopback redirect.
    const code = await callbackServer.waitForCode();

    // 4. Exchange authorization code for access + refresh tokens.
    const tokenForm = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: callbackServer.redirectUri,
      resource,
      code_verifier: codeVerifier,
    });
    if (options.requestPageSession) tokenForm.set("page_session", "1");
    const tokenRes = await fetchImpl(`${serverUrl}/api/v1/auth/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: tokenForm.toString(),
    });
    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(`OAuth token exchange failed (${tokenRes.status}): ${errText}`);
    }
    const tokenPayload = (await tokenRes.json()) as {
      page_session_ticket?: string;
      grant_id?: string;
      workspace_id?: string;
      access_token: string;
      refresh_token?: string;
      scope?: string;
      resource?: string;
    };
    if (!tokenPayload.access_token) {
      throw new Error("OAuth token exchange returned an empty access_token");
    }

    const pageTicket = options.requestPageSession ? tokenPayload.page_session_ticket : undefined;
    return {
      bearer: tokenPayload.access_token,
      oauth: {
        clientId, grantId: tokenPayload.grant_id, refreshToken: tokenPayload.refresh_token,
        scope: tokenPayload.scope ?? OAUTH_BOOTSTRAP_SCOPE,
        resource: tokenPayload.resource ?? resource,
        ...(options.requestPageSession ? { pageSessionSupported: Boolean(pageTicket) } : {}),
      },
      pageTicket,
    };
  } finally {
    await callbackServer.close();
  }
}

export async function loginAndBootstrap(
  options: LoginAndBootstrapOptions,
): Promise<LoginAndBootstrapResult> {
  options.signal?.throwIfAborted();
  const rawServerUrl = options.loopServerUrl ?? options.configStore.read().loopServerUrl;
  if (!rawServerUrl) {
    throw new Error("loopServerUrl is required before starting OAuth login");
  }
  const serverUrl = normalizeLoopServerUrl(rawServerUrl);
  const savedConfig = options.configStore.configure({ loopServerUrl: serverUrl });
  const savedBinding = savedConfig.lastBinding ?? savedConfig.binding;
  const generation = randomUUID();
  options.configStore.update(current => ({ ...current, connectionGeneration: generation }));
  const superseded = new AbortController();
  const signal = AbortSignal.any([superseded.signal, ...(options.signal ? [options.signal] : [])]);
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (options.configStore.read().connectionGeneration !== generation) throw new Error("Loop authorization cancelled by a newer connection operation");
  };
  const configChanged = () => {
    try { assertCurrent(); } catch (error) { superseded.abort(error); }
  };
  const accessToken = options.accessToken?.trim() || undefined;
  const rawFetch = options.fetchImpl ?? fetch;
  const fetchImpl: typeof fetch = async (input, init) => {
    assertCurrent();
    try {
      return await rawFetch(input, { ...init, redirect: "error", signal: AbortSignal.any([
        signal, init?.signal ?? AbortSignal.timeout(30_000),
      ]) });
    } catch (error) {
      assertCurrent();
      if (accessToken) throw new Error("Access Token login request failed");
      throw error;
    }
  };

  const hostName = hostname() || "dsh-host";
  // Loop also matches Machines by name when no existing ID is supplied.
  // A bare hostname can select Desktop's Machine and rotate its credentials.
  const profileId = options.configStore.machineProfileId(savedConfig);
  const machineName = savedBinding?.serverUrl === serverUrl && !options.machineName
    ? savedBinding.machineName : `DSH-${profileId} ${options.machineName?.trim() || hostName}`;
  // Supplying a name asks Loop to rename an existing Super Agent. Omit it
  // during ordinary login so the server preserves the owner's display name.
  const requestedAgentName = options.agentName?.trim() || undefined;
  const isSuperAgent = options.isSuperAgent ?? (accessToken ? undefined : savedBinding?.isSuperAgent ?? true);
  const callbackTimeoutMs = options.callbackTimeoutMs ?? 180_000;

  // Prefer the running daemon's native /api/local/v1/auth/login HTTP flow when
  // available so PKCE, token exchange, bootstrap, and live ServerManager
  // reconciliation stay entirely inside loop daemon.
  const runningDaemon = await options.daemonManager.inspectRunningDaemon(savedConfig).catch(error => {
    if (error instanceof DaemonUpgradeRequired) {
      return options.daemonManager.ensureDaemonRunning(undefined, { signal, assertCurrent });
    }
    if (accessToken) throw error;
    return null;
  });
  assertCurrent();
  if (accessToken) options.onProgress?.("connecting");
  if ((accessToken || !options.requestPageSession) && runningDaemon?.status.daemonCapabilities?.includes("local-http-api")) {
    watchFile(options.configStore.configPath, { persistent: false, interval: 250 }, configChanged);
    let loginId: string | undefined;
    const daemonBaseUrl = normalizeDaemonBaseUrl(runningDaemon.receipt.baseUrl);
    const controlHeaders = {
      "X-Loop-Control-Token": runningDaemon.receipt.controlToken,
      Accept: "application/json",
    };
    const cancelDaemonLogin = async () => {
      if (!loginId) return;
      await rawFetch(`${daemonBaseUrl}/api/local/v1/auth/login/${encodeURIComponent(loginId)}/cancel`, {
        method: "POST",
        redirect: "error",
        headers: controlHeaders,
        signal: AbortSignal.timeout(5_000),
      }).catch(() => {});
    };
    const finishDaemonLogin = async (remote: LoopDshBinding) => {
      const binding: LoopDshBinding = {
        serverUrl: normalizeLoopServerUrl(remote.serverUrl || serverUrl),
        workspaceId: remote.workspaceId,
        workspaceName: remote.workspaceName,
        workspaceSlug: remote.workspaceSlug,
        machineId: remote.machineId,
        machineName: remote.machineName ?? machineName,
        agentId: remote.agentId,
        memberId: remote.memberId ?? "",
        ownerMemberId: remote.ownerMemberId ?? "",
        agentName: remote.agentName ?? "DSH Assistant",
        displayName: remote.displayName,
        isSuperAgent: remote.isSuperAgent,
      };
      assertCurrent();
      options.configStore.update((current) => ({
        ...current,
        ...(accessToken ? { oauth: undefined } : {}),
        enabled: true,
        loopServerUrl: binding.serverUrl,
        binding,
        lastBinding: binding,
      }));
      const daemon = accessToken ? { ...runningDaemon, reused: true }
        : await options.daemonManager.ensureDaemonRunning(undefined, { signal, assertCurrent });
      return { binding, daemon };
    };
    try {
      const startRes = await fetchImpl(`${daemonBaseUrl}/api/local/v1/auth/login`, {
        method: "POST",
        headers: { ...controlHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          serverUrl,
          accessToken,
          runtime: "deepseek-harness",
          machineName,
          existingMachineId:
            options.existingMachineId ??
            (!accessToken && savedBinding?.serverUrl === serverUrl ? savedBinding.machineId : undefined),
          agentName: requestedAgentName,
          existingAgentId:
            options.existingAgentId ??
            (!accessToken && savedBinding?.serverUrl === serverUrl ? savedBinding.agentId : undefined),
          isSuperAgent,
          workDir: options.workDir,
          clientName: "Loop for DeepSeek Harness",
          hostSource: "dsh",
        }),
      });
      const started = await readLoginJson<DaemonLoginView>(startRes, "Daemon OAuth login start", Boolean(accessToken));
      loginId = started.loginId;
      if (accessToken) {
        if (started.phase !== "connected" || !started.binding?.workspaceId || !started.binding.machineId || !started.binding.agentId) {
          throw new Error("The Loop daemon did not return a connected Agent binding for Access Token login");
        }
        return await finishDaemonLogin(started.binding);
      }
      if (!loginId || !started.authorizeUrl) {
        throw new Error("Daemon OAuth login response missing loginId or authorizeUrl");
      }

      if (options.onAuthorizeUrl) {
        options.onProgress?.("authorizing");
        await options.onAuthorizeUrl(started.authorizeUrl);
      } else if (options.openBrowser !== false) {
        await openUrlInBrowser(started.authorizeUrl);
      }

      const deadline = Date.now() + callbackTimeoutMs;
      let reportedConnecting = false;
      while (true) {
        assertCurrent();
        if (Date.now() > deadline) {
          await cancelDaemonLogin();
          throw new Error(`Timed out after ${callbackTimeoutMs}ms waiting for OAuth browser callback`);
        }
        const pollRes = await fetchImpl(
          `${daemonBaseUrl}/api/local/v1/auth/login/${encodeURIComponent(loginId)}`,
          { method: "GET", headers: controlHeaders },
        );
        if (!pollRes.ok) {
          const errText = await pollRes.text();
          throw new Error(`Daemon OAuth login status failed (${pollRes.status}): ${errText}`);
        }
        const view = (await pollRes.json()) as DaemonLoginView;
        if (view.phase === "connecting" && !reportedConnecting) {
          reportedConnecting = true;
          options.onProgress?.("connecting");
        }
        if (view.phase === "connected" && view.binding) {
          return await finishDaemonLogin(view.binding);
        }
        if (view.phase === "error") {
          throw new Error(view.error || "Loop authorization failed");
        }
        if (view.phase === "cancelled") {
          throw new Error("Loop authorization cancelled");
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, 150);
          timer.unref?.();
          const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason instanceof Error ? signal.reason : new Error("Loop authorization cancelled"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    } catch (error) {
      await cancelDaemonLogin();
      throw error;
    } finally {
      unwatchFile(options.configStore.configPath, configChanged);
    }
  }

  watchFile(options.configStore.configPath, { persistent: false, interval: 250 }, configChanged);
  try {
    const { bearer, oauth, pageTicket } = accessToken
      ? { bearer: accessToken, oauth: undefined, pageTicket: undefined }
      : await authorizeInBrowser(options, serverUrl, hostName, fetchImpl, signal);
    // 5. Inspect bootstrap context (workspace, existing machines/agents, headless daemon artifact).
    const platformInfo = normalizeHostPlatform();
    const ctxUrl = new URL(`${serverUrl}/api/v1/auth/oauth/bootstrap/context`);
    ctxUrl.searchParams.set("os", platformInfo.os);
    ctxUrl.searchParams.set("arch", platformInfo.arch);
    if (accessToken) ctxUrl.searchParams.set("runtime", "deepseek-harness");
    const ctxRes = await fetchImpl(ctxUrl.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${bearer}`,
        Accept: "application/json",
      },
    });
    const bootCtx = await readLoginJson<OAuthBootstrapContextResponse>(ctxRes, "OAuth bootstrap context", Boolean(accessToken));

    const existingMachineId =
      options.existingMachineId ??
      (savedBinding && savedBinding.serverUrl === serverUrl &&
      savedBinding.workspaceId === bootCtx.workspaceId &&
      bootCtx.machines.some((m) => m.id === savedBinding.machineId)
        ? savedBinding.machineId
        : undefined);

    const existingAgentId =
      options.existingAgentId ??
      (!accessToken && savedBinding && savedBinding.serverUrl === serverUrl &&
      savedBinding.workspaceId === bootCtx.workspaceId &&
      bootCtx.agents.some((a) => a.id === savedBinding.agentId)
        ? savedBinding.agentId
        : undefined);

    // 6. Provision or reuse workspace Machine (connectToken) + native deepseek-harness Agent.
    const bootRes = await fetchImpl(`${serverUrl}/api/v1/auth/oauth/bootstrap`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        runtime: accessToken ? "deepseek-harness" : undefined,
        existingMachineId,
        machineName,
        hostname: hostName,
        os: platformInfo.os,
        arch: platformInfo.arch,
        existingAgentId,
        agentName: requestedAgentName,
        isSuperAgent,
        workDir: options.workDir,
      }),
    });
    const bootstrapped = await readLoginJson<OAuthBootstrapResponse>(bootRes, "OAuth Machine/Agent bootstrap", Boolean(accessToken));
    const daemonArtifact = bootstrapped.daemonArtifact ?? bootCtx.daemonArtifact;

    const binding: LoopDshBinding = {
      serverUrl: normalizeLoopServerUrl(bootstrapped.serverUrl || serverUrl),
      workspaceId: bootstrapped.workspaceId,
      workspaceName: bootCtx.workspaceName,
      workspaceSlug: bootCtx.workspaceSlug,
      machineId: bootstrapped.machine.id,
      machineName: bootstrapped.machine.name,
      agentId: bootstrapped.agent.id,
      memberId: bootstrapped.agent.memberId,
      ownerMemberId: bootCtx.memberId,
      agentName: bootstrapped.agent.name,
      displayName: bootstrapped.agent.displayName,
      isSuperAgent: bootstrapped.agent.isSuperAgent,
    };

    assertCurrent();
    options.configStore.update((current) => ({
      ...current,
      enabled: false,
      loopServerUrl: binding.serverUrl,
      oauth: pageTicket && bootCtx.userId ? {
        ...oauth, pageUserId: bootCtx.userId, pageSessionTicket: pageTicket, pageTicketExpiresAt: Date.now() + 120_000,
      } : oauth,
      binding: accessToken ? undefined : binding,
      lastBinding: current.lastBinding ?? (savedConfig.enabled !== false ? savedConfig.binding : undefined),
      daemonArtifact: daemonArtifact ?? current.daemonArtifact,
    }));

    // The daemon exchanges the one-time Machine credential before enabling this binding.
    assertCurrent();
    if (!accessToken) options.onProgress?.("connecting");
    const daemon = await options.daemonManager.connectMachine(
      {
        serverUrl: binding.serverUrl,
        connectToken: bootstrapped.machine.connectToken,
      },
      daemonArtifact,
      { signal, assertCurrent },
    );
    assertCurrent();
    options.configStore.update((current) => ({ ...current, enabled: true, binding, lastBinding: binding }));

    return {
      binding,
      daemon,
      daemonArtifact,
    };
  } finally {
    unwatchFile(options.configStore.configPath, configChanged);
  }
}
