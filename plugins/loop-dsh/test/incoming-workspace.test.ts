import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveIncomingConversation, restoreWorkspaceMemberships, type IncomingConversation } from "../src/workspace-routing.js";
import type { CordisLikeContext, DshAgentHandle } from "../src/runtime-bridge.js";
import type { HostSessionBinding } from "../src/local-turn-sync.js";
import { LoopDshService } from "../src/service.js";

async function fixture(t: test.TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "loop-incoming-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const defaultPath = join(home, "default-workspace");
  await mkdir(defaultPath);
  const workspaces = [{ id: "default", title: "Renamed default", path: defaultPath, sessionIds: [] as string[] }];
  const agents = new Map<string, DshAgentHandle>();
  let creates = 0;
  const view = (w: typeof workspaces[number]) => Object.assign(w, { async attachSession(id: string) {
    assert.equal(agents.get(id)?.session.header?.cwd, w.path, "host validates recorded cwd");
    if (!w.sessionIds.includes(id)) w.sessionIds.push(id);
  } });
  const ctx = { get(key: string) {
    if (key === "workspaceRegistry") return { list: () => workspaces.map(view), async create(path: string, title: string) {
      let w = workspaces.find(w => w.path === path);
      if (!w) { w = { id: `workspace-${workspaces.length}`, title, path, sessionIds: [] }; workspaces.push(w); }
      return view(w);
    } };
    if (key === "storageDomain") return { get: () => ({ global: { get: () => ({ initialized: true, defaultWorkspaceId: "default" }) } }) };
    if (key === "sessionController") return {
      async resolveAgent(id: string) { return agents.has(id) ? { agent: agents.get(id) } : { error: { code: "session/not-found" } }; },
      async create(input: { sessionId: string; cwd?: string; workspaceId?: string }) {
        assert.ok(!(input.cwd && input.workspaceId), "DSH accepts cwd or workspaceId, not both");
        const workspace = workspaces.find(w => w.id === input.workspaceId);
        creates++; agents.set(input.sessionId, { session: { id: input.sessionId, header: { cwd: workspace?.path ?? input.cwd } } } as DshAgentHandle);
        if (workspace) await view(workspace).attachSession(input.sessionId);
        return { sessionId: input.sessionId };
      },
      async rename(input: { sessionId: string; title: string }) { agents.get(input.sessionId)!.session.title = input.title; },
    };
  } } as CordisLikeContext;
  const request: IncomingConversation = { serverUrl: "https://loop.test", workspaceId: "ws", agentId: "agent", ownerMemberId: "owner", scopeId: "scope", title: "An incoming conversation", dshSessionId: "session-incoming" };
  const binding = (extra: Partial<HostSessionBinding>): HostSessionBinding => ({ agentId: "agent", syncServerUrl: request.serverUrl, syncWorkspaceId: "ws", syncOwnerMemberId: "owner", loopScopeKey: "key", dshSessionId: "previous", syncMode: "synced", updatedAt: "", ...extra });
  return { home, defaultPath, ctx, request, workspaces, agents, binding, creates: () => creates };
}

test("incoming standalone conversation uses the default directory without creating a workspace", async t => {
  const f = await fixture(t);
  const first = await resolveIncomingConversation(f.ctx, f.request, [], () => {}, f.home);
  assert.deepEqual(first, { dshSessionId: f.request.dshSessionId, cwd: f.defaultPath });
  assert.equal(f.workspaces.length, 1);
  assert.ok(f.workspaces[0]!.sessionIds.includes(f.request.dshSessionId));
  assert.equal(f.agents.get(f.request.dshSessionId)!.session.title, f.request.title);
  assert.deepEqual(await resolveIncomingConversation(f.ctx, f.request, [], () => {}, f.home), first);
  assert.equal(f.creates(), 1);
});

test("incoming channel matches a name once and keeps its workspace ID after either side renames", async t => {
  const f = await fixture(t);
  const path = join(f.home, "existing"); await mkdir(path);
  f.workspaces.push({ id: "existing", title: "Project", path, sessionIds: [] });
  f.request.channelId = "channel"; f.request.channelName = "Project";
  const first = await resolveIncomingConversation(f.ctx, f.request, [], () => {}, f.home);
  assert.equal(first.hostWorkspaceId, "existing");
  assert.ok(f.workspaces[1]!.sessionIds.includes(f.request.dshSessionId));
  f.workspaces[1]!.title = "Renamed in DSH";
  f.request.channelName = "Renamed in Loop";
  f.request.dshSessionId = "another-topic";
  const next = await resolveIncomingConversation(f.ctx, f.request, [f.binding({ channelId: "channel", hostWorkspaceId: "existing", cwd: path })], () => {}, f.home);
  assert.equal(next.cwd, path);
  assert.equal(next.hostWorkspaceId, "existing");
  assert.equal(f.workspaces.length, 2);
});

test("incoming channel does not adopt the default or a same-name workspace bound elsewhere", async t => {
  const f = await fixture(t);
  f.request.channelId = "../../outside"; f.request.channelName = f.workspaces[0]!.title;
  const first = await resolveIncomingConversation(f.ctx, f.request, [], () => {}, f.home);
  assert.notEqual(first.hostWorkspaceId, "default");
  assert.ok(first.cwd.startsWith(join(f.home, "loop") + "/"));
  f.request.channelId = "different-channel"; f.request.dshSessionId = "second-topic";
  const next = await resolveIncomingConversation(f.ctx, f.request, [f.binding({ channelId: "../../outside", hostWorkspaceId: first.hostWorkspaceId })], () => {}, f.home);
  assert.notEqual(next.hostWorkspaceId, first.hostWorkspaceId);
});

test("missing retained workspace and changed connection do not silently remap a conversation", async t => {
  const f = await fixture(t);
  f.request.channelId = "channel";
  await assert.rejects(resolveIncomingConversation(f.ctx, f.request, [f.binding({ channelId: "channel", hostWorkspaceId: "deleted" })], () => {}, f.home), /Restore/);
  await assert.rejects(resolveIncomingConversation(f.ctx, f.request, [], () => { throw new Error("Connection changed"); }, f.home), /Connection changed/);
  assert.equal(f.creates(), 0);
});


test("reconnect repairs previously ungrouped sessions without creating or waking them", async t => {
  const f = await fixture(t);
  f.request.channelId = "channel"; f.request.channelName = "Project";
  const placed = await resolveIncomingConversation(f.ctx, f.request, [], () => {}, f.home);
  const workspace = f.workspaces.find(w => w.id === placed.hostWorkspaceId)!;
  workspace.sessionIds.length = 0; // old plugin created cwd only
  const bindings = [f.binding({ scopeId: "scope", dshSessionId: f.request.dshSessionId, channelId: "channel", hostWorkspaceId: workspace.id, cwd: placed.cwd })];
  await restoreWorkspaceMemberships(f.ctx, bindings, () => {});
  assert.deepEqual(workspace.sessionIds, [f.request.dshSessionId]);
  await restoreWorkspaceMemberships(f.ctx, bindings, () => {});
  assert.deepEqual(workspace.sessionIds, [f.request.dshSessionId]);
  assert.equal(f.creates(), 1);
  workspace.sessionIds.length = 0;
  await assert.rejects(restoreWorkspaceMemberships(f.ctx, bindings, () => { throw Error("changed"); }), /changed/);
  assert.equal(workspace.sessionIds.length, 0);
  await restoreWorkspaceMemberships(f.ctx, [{ ...bindings[0]!, hostWorkspaceId: "removed" }], () => {});
  assert.equal(workspace.sessionIds.length, 0);
  await assert.rejects(restoreWorkspaceMemberships(f.ctx, [{ ...bindings[0]!, dshSessionId: "missing" }, ...bindings], () => {}), /missing/);
  assert.deepEqual(workspace.sessionIds, [f.request.dshSessionId], "one missing old transcript must not prevent other repairs");
});

test("workspace repair handles either startup order and filters connection identity and privacy", async t => {
  const f = await fixture(t);
  f.request.channelId = "channel";
  const placed = await resolveIncomingConversation(f.ctx, f.request, [], () => {}, f.home);
  const workspace = f.workspaces.find(w => w.id === placed.hostWorkspaceId)!;
  const binding = f.binding({ scopeId: "scope", dshSessionId: f.request.dshSessionId, channelId: "channel", hostWorkspaceId: workspace.id, cwd: placed.cwd });
  let ready = false, connected = true, reads = 0;
  const config = { enabled: true, binding: { agentId: "agent", serverUrl: "https://loop.test", workspaceId: "ws", ownerMemberId: "owner" }, sessionSyncModes: {} as Record<string, string> };
  const service = {
    cordisContext: { get: (key: string) => ready ? f.ctx.get!(key) : undefined },
    runtimeBridge: { get isConnected() { return connected; } },
    configStore: { read: () => config },
    localTurnSync: { async listBindings() { reads++; return [binding, { ...binding, dshSessionId: "other-owner", syncOwnerMemberId: "other" }]; } },
  } as unknown as LoopDshService;
  workspace.sessionIds.length = 0;
  await LoopDshService.prototype.restoreWorkspaceMemberships.call(service);
  assert.equal(reads, 0);
  ready = true;
  await LoopDshService.prototype.restoreWorkspaceMemberships.call(service);
  assert.deepEqual(workspace.sessionIds, [binding.dshSessionId]);
  workspace.sessionIds.length = 0; connected = false;
  await LoopDshService.prototype.restoreWorkspaceMemberships.call(service);
  assert.equal(reads, 1);
  connected = true; config.sessionSyncModes[binding.dshSessionId] = "local_only";
  await LoopDshService.prototype.restoreWorkspaceMemberships.call(service);
  assert.equal(workspace.sessionIds.length, 0);
  delete config.sessionSyncModes[binding.dshSessionId];
  await LoopDshService.prototype.restoreWorkspaceMemberships.call(service);
  assert.deepEqual(workspace.sessionIds, [binding.dshSessionId]);
});

test("incoming direct channel mention places a dedicated #channel session alongside topic sessions in the same workspace", async t => {
  const f = await fixture(t);
  const path = join(f.home, "dsh6"); await mkdir(path);
  f.workspaces.push({ id: "ws-dsh6", title: "dsh6", path, sessionIds: [] });

  // First, a topic session already lives inside workspace dsh6 for channel chn_dsh6.
  const topicBinding = f.binding({
    scopeId: "chn_topic_1",
    dshSessionId: "session-topic-1",
    channelId: "chn_dsh6",
    hostWorkspaceId: "ws-dsh6",
    cwd: path,
  });

  // Next, an incoming direct channel @mention resolves scopeId === channelId with title "#dsh6".
  const channelReq: IncomingConversation = {
    ...f.request,
    scopeId: "chn_dsh6",
    channelId: "chn_dsh6",
    channelName: "dsh6",
    title: "#dsh6",
    dshSessionId: "session-channel-main",
  };
  const placed = await resolveIncomingConversation(f.ctx, channelReq, [topicBinding], () => {}, f.home);
  assert.deepEqual(placed, {
    dshSessionId: "session-channel-main",
    cwd: path,
    hostWorkspaceId: "ws-dsh6",
    hostWorkspaceName: "dsh6",
  });
  assert.ok(f.workspaces[1]!.sessionIds.includes("session-channel-main"));
  assert.equal(f.agents.get("session-channel-main")!.session.title, "#dsh6");
  // Retrying the same incoming channel resolution is idempotent and does not duplicate the session.
  const repeated = await resolveIncomingConversation(f.ctx, channelReq, [topicBinding], () => {}, f.home);
  assert.deepEqual(repeated, placed);
  assert.equal(f.creates(), 1);
});
