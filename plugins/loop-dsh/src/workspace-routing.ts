import type { CordisLikeContext } from "./runtime-bridge.js";
import type { DshAgentHandle } from "./runtime-bridge.js";
import type { HostSessionBinding } from "./local-turn-sync.js";
import { createHash } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type LocalWorkspace = { kind: "standalone" } | { kind: "channel"; id: string; name: string; cwd: string };

interface WorkspaceView { id: string; title: string; path: string; sessionIds: readonly string[]; attachSession(sessionId: string): Promise<void> }
interface WorkspaceRegistry { list(): WorkspaceView[] }
interface StorageDomainView { get(name: string): { global?: { get(): unknown } } | undefined }

export class WorkspaceNotReadyError extends Error {
  constructor() { super("DSH workspaces are still loading. Retry after the workspace list appears; your local conversation is retained."); }
}

/** Read the host's public registry and domain snapshot, without opening a
 * second storage owner or inferring default status from a translated title. */
export function localWorkspace(ctx: CordisLikeContext, sessionId: string, cwd?: string): LocalWorkspace {
  const registry = ctx.get?.("workspaceRegistry") as WorkspaceRegistry | undefined;
  const storage = ctx.get?.("storageDomain") as StorageDomainView | undefined;
  const state = storage?.get("workspace")?.global?.get() as { initialized?: boolean; defaultWorkspaceId?: string } | undefined;
  if (!registry || !state?.initialized) throw new WorkspaceNotReadyError();
  const workspaces = registry.list();
  const workspace = workspaces.find(item => item.sessionIds.includes(sessionId)) ?? workspaces.find(item => cwd && item.path === cwd);
  if (!workspace || workspace.id === state.defaultWorkspaceId) return { kind: "standalone" };
  return { kind: "channel", id: workspace.id, name: workspace.title, cwd: workspace.path };
}

export interface IncomingConversation {
  serverUrl: string; workspaceId: string; agentId: string; ownerMemberId: string;
  scopeId: string; channelId?: string; channelName?: string; title?: string; dshSessionId: string;
}
export interface IncomingConversationLocation { dshSessionId: string; cwd: string; hostWorkspaceId?: string; hostWorkspaceName?: string }

/** Only local placement lives here. Loop already authorized the scope; names
 * are initial hints and persisted IDs remain authoritative after renames. */
export async function resolveIncomingConversation(
  ctx: CordisLikeContext, request: IncomingConversation, bindings: HostSessionBinding[],
  assertCurrent: () => void, dshHome = join(homedir(), ".dsh"),
): Promise<IncomingConversationLocation> {
  assertCurrent();
  const registry = ctx.get?.("workspaceRegistry") as (WorkspaceRegistry & { create(path: string, title?: string): Promise<WorkspaceView> }) | undefined;
  const storage = ctx.get?.("storageDomain") as StorageDomainView | undefined;
  const state = storage?.get("workspace")?.global?.get() as { initialized?: boolean; defaultWorkspaceId?: string } | undefined;
  const controller = ctx.get?.("sessionController") as {
    resolveAgent(id: string): Promise<{ agent?: DshAgentHandle; error?: { code?: string; message?: string } }>;
    create(input: { sessionId: string; cwd?: string; workspaceId?: string }): Promise<{ sessionId: string }>;
    rename(input: { sessionId: string; title: string }): Promise<unknown>;
  } | undefined;
  if (!registry || !state?.initialized || !controller) throw new WorkspaceNotReadyError();
  const sameConnection = bindings.filter(b => b.agentId === request.agentId && b.syncServerUrl === request.serverUrl && b.syncWorkspaceId === request.workspaceId && b.syncOwnerMemberId === request.ownerMemberId);
  const existing = sameConnection.find(b => b.dshSessionId === request.dshSessionId);
  if (existing?.syncMode === "local_only") throw new Error("This DSH session is local-only. Enable Loop sync to receive this conversation.");
  const workspaces = registry.list();
  const defaultWorkspace = workspaces.find(w => w.id === state.defaultWorkspaceId);
  let workspace: WorkspaceView | undefined;
  let cwd = existing?.cwd;
  if (request.channelId) {
    const mapped = sameConnection.filter(b => b.channelId === request.channelId && b.hostWorkspaceId);
    const ids = new Set(mapped.map(b => b.hostWorkspaceId));
    if (ids.size > 1) throw new Error("This Loop channel has conflicting DSH workspace bindings. Reconnect after selecting its intended workspace.");
    const id = existing?.hostWorkspaceId ?? mapped[0]?.hostWorkspaceId;
    workspace = id ? workspaces.find(w => w.id === id) : workspaces.find(w => w.id !== state.defaultWorkspaceId && w.title === request.channelName && !sameConnection.some(b => b.hostWorkspaceId === w.id && b.channelId && b.channelId !== request.channelId));
    if (id && !workspace) throw new Error("The linked DSH workspace is missing. Restore its workspace registration to continue syncing this channel.");
    if (!workspace) {
      const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
      const root = defaultWorkspace ? dirname(defaultWorkspace.path) : join(dshHome, "workspaces");
      const path = join(root, "loop", digest(request.serverUrl + "\n" + request.workspaceId), digest(request.channelId));
      await mkdir(path, { recursive: true });
      assertCurrent();
      workspace = await registry.create(path, request.channelName || "Loop");
    }
    if (cwd && cwd !== workspace.path) throw new Error("The saved DSH session directory differs from its linked workspace. Restore the original workspace directory.");
    cwd = workspace.path;
  } else if (!cwd) {
    // An unregistered fallback is a standalone session, never a fake channel
    // or a new default workspace after the user removed their default.
    cwd = defaultWorkspace?.path ?? join(dshHome, "conversations");
    await mkdir(cwd, { recursive: true });
    cwd = await realpath(cwd);
  }
  assertCurrent();
  let resolved = await controller.resolveAgent(request.dshSessionId);
  assertCurrent();
  if (!resolved.agent) {
    if (resolved.error?.code !== "session/not-found") throw new Error(resolved.error?.message || "DSH could not load the conversation. Retry when session loading completes.");
    const location = workspace ?? (defaultWorkspace?.path === cwd ? defaultWorkspace : undefined);
    const created = await controller.create({ sessionId: request.dshSessionId, ...(location ? { workspaceId: location.id } : { cwd }) });
    if (created.sessionId !== request.dshSessionId) throw new Error("DSH returned an unexpected session identity");
    assertCurrent();
    resolved = await controller.resolveAgent(request.dshSessionId);
    if (request.title) await controller.rename({ sessionId: request.dshSessionId, title: request.title });
  }
  assertCurrent();
  if (!resolved.agent || resolved.agent.session.header?.cwd !== cwd) throw new Error("The DSH conversation did not load in its expected directory. Restore the original session directory and retry.");
  const location = workspace ?? (defaultWorkspace?.path === cwd ? defaultWorkspace : undefined);
  if (location && !location.sessionIds.includes(request.dshSessionId)) {
    await location.attachSession(request.dshSessionId);
    assertCurrent();
  }
  return { dshSessionId: request.dshSessionId, cwd, ...(workspace ? { hostWorkspaceId: workspace.id, hostWorkspaceName: workspace.title } : {}) };
}

/** Reconcile only existing durable mappings. The host validates persisted
 * headers; no session is created, loaded, moved or woken by this repair. */
export async function restoreWorkspaceMemberships(
  ctx: CordisLikeContext, bindings: HostSessionBinding[], assertCurrent: () => void,
): Promise<void> {
  const registry = ctx.get?.("workspaceRegistry") as WorkspaceRegistry | undefined;
  const storage = ctx.get?.("storageDomain") as StorageDomainView | undefined;
  const state = storage?.get("workspace")?.global?.get() as { initialized?: boolean; defaultWorkspaceId?: string } | undefined;
  if (!registry || !state?.initialized) throw new WorkspaceNotReadyError();
  const failures: Error[] = [];
  for (const binding of bindings) {
    assertCurrent();
    if (!binding.scopeId) continue;
    const workspaces = registry.list();
    if (workspaces.some(w => w.sessionIds.includes(binding.dshSessionId))) continue;
    const id = binding.hostWorkspaceId ?? (!binding.channelId ? state.defaultWorkspaceId : undefined);
    const workspace = workspaces.find(w => w.id === id && w.path === binding.cwd);
    if (!workspace) continue;
    try { await workspace.attachSession(binding.dshSessionId); }
    catch (error) { failures.push(new Error(`Could not restore session ${binding.dshSessionId}: ${String(error)}`)); }
    assertCurrent();
  }
  if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join("; "));
}
