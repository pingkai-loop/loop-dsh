import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveIncomingConversation, type IncomingConversation } from "../src/workspace-routing.js";
import type { CordisLikeContext, DshAgentHandle } from "../src/runtime-bridge.js";
import type { HostSessionBinding } from "../src/local-turn-sync.js";

async function fixture(t: test.TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "loop-incoming-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const defaultPath = join(home, "default-workspace");
  await mkdir(defaultPath);
  const workspaces = [{ id: "default", title: "Renamed default", path: defaultPath, sessionIds: [] as string[] }];
  const agents = new Map<string, DshAgentHandle>();
  let creates = 0;
  const ctx = { get(key: string) {
    if (key === "workspaceRegistry") return { list: () => workspaces, async create(path: string, title: string) {
      let w = workspaces.find(w => w.path === path);
      if (!w) { w = { id: `workspace-${workspaces.length}`, title, path, sessionIds: [] }; workspaces.push(w); }
      return w;
    } };
    if (key === "storageDomain") return { get: () => ({ global: { get: () => ({ initialized: true, defaultWorkspaceId: "default" }) } }) };
    if (key === "sessionController") return {
      async resolveAgent(id: string) { return agents.has(id) ? { agent: agents.get(id) } : { error: { code: "session/not-found" } }; },
      async create(input: { sessionId: string; cwd: string }) { creates++; agents.set(input.sessionId, { session: { id: input.sessionId, header: { cwd: input.cwd } } } as DshAgentHandle); return { sessionId: input.sessionId }; },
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
