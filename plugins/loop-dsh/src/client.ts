import { loopReferenceUrl } from "./resource-links.js";
export { loopReferenceUrl } from "./resource-links.js";
import { createElement as h, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { ConnectionView } from "./connection-ui.js";
import type { LocalSessionView } from "./service.js";
import type { HostSessionBinding, SessionAssociation, SessionAssociationPreview } from "./local-turn-sync.js";
import type { HostRuntimeBridgeStatus } from "./daemon-manager.js";

export const en = {
  title: "Loop", description: "Connect this DeepSeek Harness to your Loop workspace.",
  server: "Loop server", save: "Save server", login: "Sign in to Loop", disconnect: "Disconnect",
  reconnect: "Reconnect", cancel: "Cancel sign-in", continue: "Continue authorization in browser",
  popup: "If the browser did not open, use the authorization link below.", loading: "Loading…",
  starting: "Preparing sign-in…", authorizing: "Waiting for browser authorization…", connecting: "Connecting to Loop…",
  connected: "Connected", disconnected: "Not connected", daemonReady: "Waiting for the DSH runtime",
  toolsConnecting: "Preparing Loop tools…",
  serverConnecting: "Local runtime attached; connecting to the Loop server…",
  serverDisconnected: "Local runtime attached; the Loop server connection is offline",
  serverRevoked: "Loop server authorization was revoked. Sign in again.",
  serverUnknown: "Local runtime attached; Loop server connection is not confirmed",
  openWorkspace: "Open Loop workspace",
  openingResource: "Opening Loop resource…", resourceUnavailable: "Could not open this Loop resource.",
  upgrade: "Upgrade Loop Daemon", upgradeHelp: "Use Loop’s native updater, then reconnect. Other Loop sessions follow the updater’s normal restart behavior.",
  cancelled: "Sign-in cancelled", error: "Connection failed", workspace: "Workspace", agent: "Agent",
  sync: "New sessions sync to Loop. Sessions set to local only: {count}.",
  inactive: "Synchronization is paused while disconnected.", saved: "Server saved. Sign in to connect.",
  deliveryTitle: "Local message delivery (whole Daemon)", deliveryClear: "No queued or failed local messages.",
  deliveryPending: "{pending} messages are waiting to sync. They have not been confirmed in Loop.",
  deliveryFailed: "{failed} messages failed to sync; {pending} are still waiting. A confirmed link does not mean these messages were delivered.",
  deliveryUnavailable: "Message delivery status is unavailable. Delivery has not been confirmed.",
  deliveryAccess: "Loop no longer permits this delivery. Check the destination and your access in Loop.",
  deliveryMissing: "Loop could not find the destination. Check it in Loop before linking future messages again.",
  deliveryOffline: "The Loop server connection is offline; queued messages wait for reconnection.",
  deliveryRetry: "The Daemon will retry temporary failures under its normal recovery policy.",
  deliveryRejected: "Loop rejected delivery. Check the destination or reconnect after updating Loop. Earlier failed messages are not moved to a new target.",
  sessions: "Local sessions", refreshSessions: "Refresh sessions", selectSession: "Choose an open DSH session",
  noSessions: "Open a local DSH session to manage its sharing.", sessionPrivacy: "Session privacy", syncedMode: "Sync to Loop", localOnlyMode: "Local only",
  association: "Share future messages with", taskTarget: "Task", projectTarget: "Project and channel", taskReference: "Task link or number", projectReference: "Project link", channelId: "Project channel",
  futureOnly: "Share only messages created after this confirmation. Earlier history stays private; future messages also remain in your private Loop conversation.",
  confirmAssociation: "Link future messages", removeAssociation: "Stop sharing with target", currentAssociation: "Current target", privateSession: "Private conversation only",
  associationSaved: "Future messages are linked to {target}.", associationRemoved: "Target sharing stopped. Earlier messages will not be sent to a new target.",
  resolveTarget: "Check target", resolvedTarget: "Confirmed Loop target",
  taskPlaceholder: "Paste a Loop task link or enter #T123", projectPlaceholder: "Paste the project page link from Loop",
  chooseChannel: "Choose the channel to share with", noLinkedChannels: "This project has no linked channel you can post to. Link a writable channel in Loop, then check the project again.", resourceReferenceHelp: "Copy the resource link from your Loop workspace. Existing internal IDs are also accepted.",
};
export const zh: Record<keyof typeof en, string> = {
  title: "Loop", description: "将此 DeepSeek Harness 连接到你的 Loop 工作区。",
  server: "Loop 服务地址", save: "保存服务地址", login: "登录 Loop", disconnect: "断开连接",
  reconnect: "重新连接", cancel: "取消登录", continue: "在浏览器继续授权",
  popup: "如果浏览器没有打开，请点击下方授权链接。", loading: "正在加载…",
  starting: "正在准备登录…", authorizing: "等待浏览器授权…", connecting: "正在连接 Loop…",
  connected: "已连接", disconnected: "未连接", daemonReady: "等待 DSH 运行时接入",
  toolsConnecting: "正在准备 Loop 工具…",
  serverConnecting: "本地运行时已接入，正在连接 Loop 服务器…",
  serverDisconnected: "本地运行时已接入，Loop 服务器连接已离线",
  serverRevoked: "Loop 服务器授权已撤销，请重新登录。",
  serverUnknown: "本地运行时已接入，尚未确认 Loop 服务器连接",
  openWorkspace: "打开 Loop 工作区",
  openingResource: "正在打开 Loop 资源…", resourceUnavailable: "无法打开此 Loop 资源。",
  upgrade: "升级 Loop Daemon", upgradeHelp: "使用 Loop 原生升级程序后重新连接；其他 Loop 会话按原生升级流程重启。",
  cancelled: "已取消登录", error: "连接失败", workspace: "工作区", agent: "Agent",
  sync: "新会话默认同步到 Loop。已设置为仅本地的会话：{count}。",
  inactive: "断开连接期间暂停同步。", saved: "服务地址已保存，登录后即可连接。",
  deliveryTitle: "本地消息投递（整个 Daemon）", deliveryClear: "当前没有排队或失败的本地消息。",
  deliveryPending: "有 {pending} 条消息等待同步，尚未确认写入 Loop。",
  deliveryFailed: "有 {failed} 条消息同步失败，另有 {pending} 条等待处理。关联已确认不代表这些消息已送达。",
  deliveryUnavailable: "暂时无法读取消息投递状态，尚不能确认消息已送达。",
  deliveryAccess: "Loop 已不允许此次投递，请在 Loop 中检查目标及你的访问权限。",
  deliveryMissing: "Loop 找不到投递目标，请先在 Loop 中检查，再关联后续消息。",
  deliveryOffline: "Loop 服务器连接已离线，排队消息正在等待重新连接。",
  deliveryRetry: "Daemon 会按原有恢复策略重试临时失败。",
  deliveryRejected: "Loop 拒绝了投递。请检查目标，或更新 Loop 后重新连接。此前失败消息不会搬到新目标。",
  sessions: "本地会话", refreshSessions: "刷新会话", selectSession: "选择已打开的 DSH 会话",
  noSessions: "打开一个本地 DSH 会话后，可在这里管理共享。", sessionPrivacy: "会话隐私", syncedMode: "同步到 Loop", localOnlyMode: "仅本地",
  association: "将后续消息共享到", taskTarget: "任务", projectTarget: "项目和频道", taskReference: "任务链接或编号", projectReference: "项目链接", channelId: "项目频道",
  futureOnly: "只共享本次确认之后产生的消息。此前历史保持私密；之后的消息也会保留在你的 Loop 私人会话中。",
  confirmAssociation: "关联后续消息", removeAssociation: "停止向目标共享", currentAssociation: "当前目标", privateSession: "仅私人会话",
  associationSaved: "后续消息已关联到 {target}。", associationRemoved: "已停止向目标共享。此前消息不会追发到新目标。",
  resolveTarget: "检查目标", resolvedTarget: "已核实的 Loop 目标",
  taskPlaceholder: "粘贴 Loop 任务链接，或输入 #T123", projectPlaceholder: "粘贴 Loop 项目页面的链接",
  chooseChannel: "选择要共享到的频道", noLinkedChannels: "该项目还没有你可写入的关联频道。请先在 Loop 中关联可发言的频道，再检查此项目。", resourceReferenceHelp: "从 Loop 工作区复制资源链接即可；也兼容已有的内部 ID。",
};
type LocaleKey = keyof typeof en;
type Call = <T>(endpoint: string, payload?: object, signal?: AbortSignal) => Promise<T>;
interface PanelProps { t: (key: LocaleKey) => string; call: Call }
interface ClientContext {
  inputTriggers: { registerSource(source: CatalogSource): () => void };
  effect(setup: () => (() => unknown) | undefined, label?: string): unknown;
  locale: { register(namespace: string, values: object): () => void; bind(namespace: string): (key: LocaleKey) => string };
  slots: {
    inject(name: string, setup: () => unknown): unknown;
    register<P extends object>(options: object, component: (props: P) => ReactNode): unknown;
  };
  sidebarRightTabs: { register(definition: object): () => void };
  connection: { rpc: { call(channel: string, endpoint: string, payload: object, signal?: AbortSignal): Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }> } };
}

const buttonStyle: CSSProperties = { font: "inherit", padding: "9px 14px", border: "1px solid #8886", borderRadius: 8, cursor: "pointer", background: "transparent", color: "inherit" };
const fieldStyle: CSSProperties = { display: "block", width: "100%", boxSizing: "border-box", padding: 8, margin: "6px 0 12px", font: "inherit", color: "inherit", background: "transparent", border: "1px solid #8886", borderRadius: 6 };

function LocalSessionsPanel({ t, call }: PanelProps) {
  const [sessions, setSessions] = useState<LocalSessionView[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [kind, setKind] = useState<"task" | "project">("task");
  const [targetId, setTargetId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [resolved, setResolved] = useState<SessionAssociationPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selected = sessions.find(session => session.dshSessionId === sessionId);
  const refresh = async (signal?: AbortSignal) => {
    const next = await call<LocalSessionView[]>("sessions", {}, signal);
    if (!signal?.aborted) { setSessions(next); setSessionId(current => next.some(session => session.dshSessionId === current) ? current : next[0]?.dshSessionId ?? ""); }
  };
  useEffect(() => {
    const abort = new AbortController();
    void refresh(abort.signal).catch(failure => { if (!abort.signal.aborted) setError(String(failure)); });
    return () => abort.abort();
  }, [call]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const associate = async (association: SessionAssociation | null) => {
    if (!selected) return;
    const binding = await call<HostSessionBinding>("session-association", { dshSessionId: selected.dshSessionId,
      expectedGeneration: selected.binding?.associationGeneration ?? 0, association, confirmFutureOnly: confirmed });
    await refresh(); setConfirmed(false); setResolved(undefined);
    setNotice(binding.association ? t("associationSaved").replace("{target}", binding.association.title || binding.association.target) : t("associationRemoved"));
  };
  return h("section", { "aria-label": t("sessions"), style: { borderTop: "1px solid #8884", marginTop: 24, paddingTop: 12 } },
    h("h3", null, t("sessions")),
    h("button", { type: "button", disabled: busy, style: buttonStyle, onClick: () => void run(() => refresh()) }, t("refreshSessions")),
    sessions.length === 0 ? h("p", null, t("noSessions")) : h("div", null,
      h("label", { htmlFor: "loop-dsh-local-session" }, t("selectSession")),
      h("select", { id: "loop-dsh-local-session", value: sessionId, disabled: busy, style: fieldStyle,
        onChange: (event: { target: { value: string } }) => { setSessionId(event.target.value); setConfirmed(false); setResolved(undefined); setNotice(""); } },
        ...sessions.map(session => h("option", { key: session.dshSessionId, value: session.dshSessionId }, `${session.title}${session.cwd ? ` — ${session.cwd}` : ""}`))),
      selected ? h("div", null,
        h("label", { htmlFor: "loop-dsh-session-privacy" }, t("sessionPrivacy")),
        h("select", { id: "loop-dsh-session-privacy", value: selected.syncMode, disabled: busy, style: fieldStyle,
          onChange: (event: { target: { value: string } }) => void run(async () => { await call("session-sync-mode", { dshSessionId: selected.dshSessionId, syncMode: event.target.value }); await refresh(); }) },
          h("option", { value: "synced" }, t("syncedMode")), h("option", { value: "local_only" }, t("localOnlyMode"))),
        h("p", null, t("currentAssociation"), ": ", selected.binding?.association ? `${selected.binding.association.title || selected.binding.association.target} (${selected.binding.association.target})` : t("privateSession")),
        h("label", { htmlFor: "loop-dsh-association-kind" }, t("association")),
        h("select", { id: "loop-dsh-association-kind", value: kind, disabled: busy, style: fieldStyle, onChange: (event: { target: { value: "task" | "project" } }) => { setKind(event.target.value); setConfirmed(false); setResolved(undefined); } },
          h("option", { value: "task" }, t("taskTarget")), h("option", { value: "project" }, t("projectTarget"))),
        h("label", { htmlFor: "loop-dsh-association-target" }, t(kind === "task" ? "taskReference" : "projectReference")),
        h("input", { id: "loop-dsh-association-target", value: targetId, placeholder: t(kind === "task" ? "taskPlaceholder" : "projectPlaceholder"), disabled: busy, style: fieldStyle, onChange: (event: { target: { value: string } }) => { setTargetId(event.target.value); setConfirmed(false); setResolved(undefined); } }),
        h("p", null, t("resourceReferenceHelp")),
        h("button", { type: "button", style: buttonStyle, disabled: busy || !targetId.trim(), onClick: () => void run(async () => {
          setResolved(await call<SessionAssociationPreview>("session-association-resolve", { dshSessionId: selected.dshSessionId, association: kind === "task" ? { kind, taskId: targetId.trim() } : { kind, projectId: targetId.trim() } })); setConfirmed(false);
        }) }, t("resolveTarget")),
        resolved?.kind === "project" && resolved.linkedChannels?.length === 0 ? h("p", null, t("noLinkedChannels")) : null,
        resolved?.kind === "project" && resolved.linkedChannels && resolved.linkedChannels.length > 0 ? h("div", null,
          h("label", { htmlFor: "loop-dsh-association-channel" }, t("channelId")),
          h("select", { id: "loop-dsh-association-channel", value: resolved.channelId || "", disabled: busy, style: fieldStyle, onChange: (event: { target: { value: string } }) => {
            const channelId = event.target.value;
            if (!channelId) { setResolved({ ...resolved, channelId: undefined, target: undefined, scopeId: undefined }); setConfirmed(false); return; }
            void run(async () => {
              const canonical = await call<SessionAssociationPreview>("session-association-resolve", { dshSessionId: selected.dshSessionId, association: { kind: "project", projectId: resolved.projectId, channelId } });
              setResolved({ ...canonical, linkedChannels: resolved.linkedChannels }); setConfirmed(false);
            });
          } }, h("option", { value: "" }, t("chooseChannel")), ...resolved.linkedChannels.map(channel => h("option", { key: channel.id, value: channel.id }, channel.title)))) : null,
        resolved ? h("p", null, t("resolvedTarget"), ": ", resolved.title || resolved.target, resolved.target ? ` (${resolved.target})` : "") : null,
        h("label", { style: { display: "block", margin: "12px 0" } }, h("input", { type: "checkbox", checked: confirmed, disabled: busy || !resolved?.target || !resolved.scopeId || selected.syncMode === "local_only", onChange: (event: { target: { checked: boolean } }) => setConfirmed(event.target.checked) }), " ", t("futureOnly")),
        h("div", { style: { display: "flex", flexWrap: "wrap", gap: 8 } },
          h("button", { type: "button", style: buttonStyle, disabled: busy || !confirmed || !resolved?.target || !resolved.scopeId || selected.syncMode === "local_only", onClick: () => void run(() => associate(resolved as SessionAssociation)) }, t("confirmAssociation")),
          selected.binding?.association ? h("button", { type: "button", style: buttonStyle, disabled: busy, onClick: () => void run(() => associate(null)) }, t("removeAssociation")) : null)) : null),
    error ? h("p", { role: "alert", style: { color: "#b74336", overflowWrap: "anywhere" } }, error) : null,
    notice ? h("p", { role: "status" }, notice) : null);
}

export function connectionPresentation(view?: ConnectionView): { label: LocaleKey; connected: boolean } {
  if (!view) return { label: "loading", connected: false };
  const { status, login } = view;
  if (["starting", "authorizing", "connecting"].includes(login.phase)) return { label: login.phase as LocaleKey, connected: false };
  const attached = status.config.enabled !== false && status.bridgeConnected && status.bridgeStatus?.attached;
  if (attached) {
    const server = status.bridgeStatus?.serverConnection;
    const binding = status.config.binding;
    const matches = binding && server?.serverUrl?.replace(/\/+$/, "") === binding.serverUrl.replace(/\/+$/, "") && server.workspaceId === binding.workspaceId;
    const state = matches ? server?.state : "unknown";
    if (state === "connected") {
      if (status.connectionError) return { label: "error", connected: false };
      if (status.localSessionsConnecting) return { label: "toolsConnecting", connected: false };
      return { label: "connected", connected: true };
    }
    return { label: state === "revoked" ? "serverRevoked" : state === "connecting" ? "serverConnecting"
      : state === "disconnected" ? "serverDisconnected" : "serverUnknown", connected: false };
  }
  return { label: status.config.enabled !== false && status.daemonRunning ? "daemonReady" : "disconnected", connected: false };
}

export function syncDeliveryPresentation(status?: HostRuntimeBridgeStatus | null): { label: LocaleKey; pending: number; failed: number; reason?: LocaleKey; alert: boolean } {
  const sync = status?.localTurnSync;
  if (!sync || !Number.isSafeInteger(sync.pending) || sync.pending < 0 || !Number.isSafeInteger(sync.failed) || sync.failed < 0) return { label: "deliveryUnavailable", pending: 0, failed: 0, alert: true };
  const { pending, failed } = sync;
  if (!pending && !failed) return { label: sync.lastError ? "deliveryUnavailable" : "deliveryClear", pending, failed, alert: Boolean(sync.lastError) };
  const error = sync.lastError ?? "";
  const reason: LocaleKey = /\b(?:401|403)\b|owner|revok|forbidden/i.test(error) ? "deliveryAccess"
    : /\b404\b|not found/i.test(error) ? "deliveryMissing"
    : status?.serverConnection?.state === "disconnected" || status?.serverConnection?.state === "connecting" ? "deliveryOffline"
    : failed ? "deliveryRejected" : "deliveryRetry";
  return { label: failed ? "deliveryFailed" : "deliveryPending", pending, failed, reason, alert: failed > 0 };
}

export function LoopPanel({ t, call }: PanelProps) {
  const [view, setView] = useState<ConnectionView>();
  const [serverUrl, setServerUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const cancelRequested = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [authorizeUrl, setAuthorizeUrl] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || abort.signal.aborted) return;
      pending = true;
      try {
        const next = await call<ConnectionView>("status", {}, abort.signal);
        if (!abort.signal.aborted) {
          setView(next);
          setServerUrl(current => current || next.status.config.loopServerUrl || "");
          setAuthorizeUrl(next.login.authorizeUrl || "");
        }
      } catch (failure) {
        if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
      } finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 1_500);
    return () => { clearInterval(timer); abort.abort(); };
  }, [call]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const login = () => {
    cancelRequested.current = false;
    // Open synchronously with the click, as DSH's built-in account UI does.
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    void run(async () => {
      try {
        const result = await call<{ authorizeUrl: string }>("login", { serverUrl });
        if (cancelRequested.current) { popup?.close(); return; }
        setAuthorizeUrl(result.authorizeUrl);
        setNotice(t("popup"));
        if (popup && !popup.closed) popup.location.replace(result.authorizeUrl);
        // Electron denies about:blank but opens HTTP(S) through its normal browser handler.
        else window.open(result.authorizeUrl, "_blank", "noopener,noreferrer");
        setView(await call<ConnectionView>("status"));
      } catch (failure) { popup?.close(); if (!cancelRequested.current) throw failure; }
    });
  };
  const cancelLogin = async () => {
    cancelRequested.current = true;
    setCancelling(true); setError("");
    try {
      setView(await call<ConnectionView>("cancel-login"));
      setAuthorizeUrl(""); setNotice("");
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setCancelling(false); }
  };
  const status = view?.status;
  const phase = view?.login.phase;
  const pendingLogin = phase === "starting" || phase === "authorizing" || phase === "connecting";
  const { connected, label } = connectionPresentation(view);
  const delivery = syncDeliveryPresentation(status?.bridgeStatus);
  const localOnlyCount = Object.values(status?.config.sessionSyncModes ?? {}).filter(mode => mode === "local_only").length;
  const visibleError = error || view?.login.error || status?.connectionError || status?.modelCatalogError;
  return h("section", { "aria-label": t("title"), style: { maxWidth: 720, padding: 20, fontSize: 15, lineHeight: 1.6 } },
    h("h2", null, t("title")),
    h("p", null, t("description")),
    h("p", { role: "status", "aria-live": "polite" }, label === "connected" ? "● " : "○ ", t(label)),
    h("label", { htmlFor: "loop-dsh-server" }, t("server")),
    h("input", { id: "loop-dsh-server", value: serverUrl, type: "url", disabled: busy || pendingLogin,
      onChange: (event: { target: { value: string } }) => setServerUrl(event.target.value),
      style: { display: "block", boxSizing: "border-box", width: "100%", minWidth: 0, padding: 10, margin: "8px 0 16px", border: "1px solid #8886", borderRadius: 8, background: "transparent", color: "inherit", font: "inherit" } }),
    h("div", { style: { display: "flex", flexWrap: "wrap", gap: 8 } },
      h("button", { type: "button", style: buttonStyle, disabled: busy || pendingLogin || !serverUrl.trim(), onClick: () => void run(async () => { setView(await call<ConnectionView>("configure", { serverUrl })); setNotice(t("saved")); }) }, t("save")),
      h("button", { type: "button", style: buttonStyle, disabled: busy || pendingLogin || !serverUrl.trim(), onClick: login }, t("login")),
      pendingLogin ? h("button", { type: "button", style: buttonStyle, disabled: cancelling, onClick: () => void cancelLogin() }, t("cancel")) : null,
      status?.config.binding ? h("button", { type: "button", style: buttonStyle, disabled: busy || pendingLogin, onClick: () => void run(async () => { setView(await call<ConnectionView>("disconnect")); setAuthorizeUrl(""); }) }, t("disconnect")) : null,
      status?.config.binding && (!connected || visibleError) && !pendingLogin ? h("button", { type: "button", style: buttonStyle, disabled: busy, onClick: () => void run(async () => { setView(await call<ConnectionView>("connect")); }) }, t("reconnect")) : null),
    notice && (notice !== t("popup") || (pendingLogin && authorizeUrl)) ? h("p", { role: "status" }, notice) : null,
    authorizeUrl ? h("p", null, h("a", { href: authorizeUrl, target: "_blank", rel: "noopener noreferrer" }, t("continue"))) : null,
    visibleError ? h("p", { role: "alert", style: { color: "#b74336", overflowWrap: "anywhere" } }, t("error"), ": ", visibleError) : null,
    status?.daemonUpgradeRequired ? h("div", null,
      h("p", null, t("upgradeHelp")),
      h("button", { type: "button", style: buttonStyle, disabled: busy || pendingLogin,
        onClick: () => void run(async () => { setView(await call<ConnectionView>("upgrade-daemon")); }) }, t("upgrade"))) : null,
    status?.config.binding ? h("dl", null,
      h("dt", null, t("workspace")), h("dd", { style: { marginLeft: 0 } }, status.config.binding.workspaceName || status.config.binding.workspaceId),
      h("dt", null, t("agent")), h("dd", { style: { marginLeft: 0 } }, status.config.binding.displayName || status.config.binding.agentName)) : null,
    connected && status?.config.binding && status.config.loopServerUrl ? h("p", null, h("a", {
      href: `${status.config.loopServerUrl.replace(/\/+$/, "")}/w/${encodeURIComponent(status.config.binding.workspaceId)}`,
      target: "_blank", rel: "noopener noreferrer",
    }, t("openWorkspace"))) : null,
    view ? h("p", null, status?.config.enabled === false || !status?.config.binding ? t("inactive") : t("sync").replace("{count}", String(localOnlyCount))) : null,
    status?.config.binding && status.daemonRunning ? h("section", { "aria-label": t("deliveryTitle"), style: { padding: 12, border: `1px solid ${delivery.alert ? "#b7433688" : "#8884"}`, borderRadius: 8 } },
      h("strong", null, t("deliveryTitle")),
      h("p", { role: delivery.alert ? "alert" : "status", style: { margin: "6px 0" } }, t(delivery.label).replace("{pending}", String(delivery.pending)).replace("{failed}", String(delivery.failed))),
      delivery.reason ? h("p", { style: { margin: "6px 0" } }, t(delivery.reason)) : null) : null,
    connected ? h(LocalSessionsPanel, { t, call }) : null,
  );
}

/** DSH's public file-resource grammar preserves a rooted Markdown link after the session ID. */
export function loopReferenceAddress(address: string): { dshSessionId: string; path: string } | undefined {
  const match = /^dsh-resource:\/\/file\/session\/([^/?#]+)\/(\/mentions\/[^?#]+)$/.exec(address);
  if (!match) return;
  try {
    const dshSessionId = decodeURIComponent(match[1]!);
    const path = match[2]!.split("/").map(decodeURIComponent).join("/");
    if (!dshSessionId || /[/\\\u0000-\u001f]/.test(dshSessionId) || /[\\\u0000-\u001f]/.test(path)) return;
    return { dshSessionId, path };
  } catch { return; }
}


interface ReferencePanelProps extends PanelProps {
  useTabInfo(): { tab: { navigation: { address: string }; signal: AbortSignal; actions: {
    openTab(kind: string, options: { params: { url: string }; replaceTab: boolean }): void;
  } } };
}

function LoopReferencePanel({ t, call, useTabInfo }: ReferencePanelProps): ReactNode {
  const { tab } = useTabInfo();
  const [error, setError] = useState("");
  useEffect(() => {
    const lifetime = new AbortController();
    const signal = AbortSignal.any([tab.signal, lifetime.signal]);
    void (async () => {
      const reference = loopReferenceAddress(tab.navigation.address);
      if (!reference) throw new Error(t("resourceUnavailable"));
      const origin = await call<{ serverUrl: string; workspaceId: string }>("session-resource-origin", { dshSessionId: reference.dshSessionId }, signal);
      if (!signal.aborted) tab.actions.openTab("browser", { params: { url: loopReferenceUrl(origin, reference.path) }, replaceTab: true });
    })().catch(failure => { if (!signal.aborted) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => lifetime.abort();
  }, [tab.navigation.address, tab.signal, tab.actions, call, t]);
  return h("p", { role: error ? "alert" : "status", style: { padding: 16, overflowWrap: "anywhere" } }, error ? `${t("resourceUnavailable")} ${error}` : t("openingResource"));
}

interface CatalogCandidate { name: string; value: string; description?: string; hint?: string }
interface CatalogSource {
  trigger: "@" | "/";
  name: string;
  order: number;
  candidates(session: { sessionId: string }, request: { query: string; quoted?: boolean; drilled?: boolean; signal: AbortSignal }): Promise<CatalogCandidate[]>;
  onPick(pick: { candidate: CatalogCandidate; session: { sessionId: string } }): { insert: { source: string; ref: string; label: string; appearance: "session" | "skill"; clipboardText: string } };
  codec: { clipboardText(ref: string): string; serialize(ref: string, signal: AbortSignal): Promise<string> };
}

/** Public composer references carry stable IDs; each occurrence is independent,
 * so mentioning several Agents never overwrites an earlier selection. */
export function createCatalogSource(kind: "agents" | "knowledge", call: Call): CatalogSource {
  const source = kind === "agents" ? "Loop Agents" : "Loop Knowledge";
  const trigger = kind === "agents" ? "@" : "/";
  return {
    trigger, name: source, order: 26,
    async candidates(_session, request) {
      if (request.quoted) return [];
      const rawQuery = request.query.trim();
      // Match the displayed prefix as well as the resource name, including /loo.
      const query = /^l(?:o(?:o(?:p)?)?)?$/i.test(rawQuery) ? "" : rawQuery.replace(/^loop\s*(?:·\s*|\s+)/i, "");
      const page = await call<import("./catalog.js").CatalogPage>("catalog", { kind, query }, request.signal);
      request.signal.throwIfAborted();
      const entries = page.entries.map(entry => ({
        name: `Loop · ${entry.name}`, description: entry.description, hint: entry.id,
        value: JSON.stringify({ kind, identity: page.identity, entry }),
      }));
      if (page.hasMore && entries.length) entries[entries.length - 1]!.hint = "More matches: type a more specific name / 继续输入名称可查找更多结果";
      return entries;
    },
    onPick({ candidate }) {
      return { insert: { source, ref: candidate.value, label: candidate.name,
        appearance: kind === "agents" ? "session" : "skill", clipboardText: `${trigger}${candidate.name}` } };
    },
    codec: {
      clipboardText: ref => `${trigger}Loop · ${(JSON.parse(ref) as import("./catalog.js").CatalogReference).entry.name}`,
      serialize: (ref, signal) => call<string>("catalog-reference", { reference: JSON.parse(ref) }, signal),
    },
  };
}

export const inject = ["slots", "locale", "connection", "sidebarRightTabs", "inputTriggers"];
export function apply(ctx: ClientContext): void {
  const namespace = "loopDsh.connection";
  ctx.effect(() => ctx.locale.register(namespace, { en, zh }), "loop-dsh: dictionaries");
  const t = ctx.locale.bind(namespace);
  const call: Call = async <T>(endpoint: string, payload: object = {}, signal?: AbortSignal) => {
    const result = await ctx.connection.rpc.call("/loop-dsh", endpoint, payload, signal);
    if (!result.ok) throw new Error(result.error.message);
    return result.value as T;
  };
  for (const kind of ["agents", "knowledge"] as const) {
    ctx.effect(() => ctx.inputTriggers.registerSource(createCatalogSource(kind, call)), `loop-dsh: ${kind} input source`);
  }
  ctx.slots.inject("settings.section", () => ctx.slots.register({
    name: "settings.section", id: "loop-dsh", order: 35, label: () => t("title"),
    locale: namespace, inject: () => ({ call }),
  }, LoopPanel));
  const referenceType = "@pingkai/loop-dsh/reference";
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: referenceType, kind: "loop-reference", patterns: ["dsh-resource://file/session/*//mentions/**"],
    canOpen: (address: string) => Boolean(loopReferenceAddress(address)), title: () => "Loop",
  }), "loop-dsh: resource references");
  ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab", key: referenceType, locale: namespace, inject: () => ({ call }),
  }, LoopReferencePanel));
}

export default { inject, apply };
