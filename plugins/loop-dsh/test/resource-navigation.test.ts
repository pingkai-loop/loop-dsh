import assert from "node:assert/strict";
import test from "node:test";
import { loopReferenceAddress, loopReferenceUrl } from "../src/client.js";
import { LoopDshService } from "../src/service.js";
import { parseLoopReferenceUrl } from "../src/resource-links.js";

test("canonical resource pages retain their original server and workspace for the shared embedded session", () => {
  assert.deepEqual(parseLoopReferenceUrl("https://loop.test/base/w/original%20workspace/mentions/kb/one/doc/two"), {
    serverUrl: "https://loop.test/base", workspaceId: "original workspace", path: "/mentions/kb/one/doc/two",
  });
  for (const url of ["https://loop.test/w/ws/tasks", "https://secret@loop.test/w/ws/mentions/agent/a", "javascript:alert(1)",
    "https://loop.test/w/ws/mentions/kb/a?token=secret", "https://loop.test/w/%FF/mentions/agent/a"]) {
    assert.equal(parseLoopReferenceUrl(url), undefined);
  }
});

test("resource navigation preserves the source session and delegates resource kinds to Loop", () => {
  for (const path of ["/mentions/doc/doc_1", "/mentions/kb/kb_1/doc/doc_1", "/mentions/task/tsk_1", "/mentions/future-kind/new_1"]) {
    const address = "dsh-resource://file/session/session%20one/" + path.split("/").map(encodeURIComponent).join("/");
    const reference = loopReferenceAddress(address)!;
    assert.deepEqual(reference, { dshSessionId: "session one", path });
    assert.equal(loopReferenceUrl({ serverUrl: "https://loop.example/prefix/", workspaceId: "ws original" }, reference.path), `https://loop.example/prefix/w/ws%20original${path}`);
  }
  assert.equal(loopReferenceAddress("dsh-resource://file/session/s1//work/mentions/doc/doc_1"), undefined);
  assert.equal(loopReferenceAddress("dsh-resource://file/absolute/mentions/doc/doc_1"), undefined);
  assert.equal(loopReferenceAddress("https://outside.example/mentions/doc/doc_1"), undefined);
  assert.equal(loopReferenceAddress("dsh-resource://file/session/%FF//mentions/doc/doc_1"), undefined);
  for (const path of ["/mentions/../../settings", "/mentions/%2e%2e/settings", "/mentions/doc/doc_1?token=bad", "/mentions/doc/doc_1#bad", "//outside.example/mentions/doc/doc_1"]) {
    assert.throws(() => loopReferenceUrl({ serverUrl: "https://loop.example", workspaceId: "ws" }, path));
  }
  assert.throws(() => loopReferenceUrl({ serverUrl: "https://secret@loop.example", workspaceId: "ws" }, "/mentions/doc/doc_1"));
  assert.throws(() => loopReferenceUrl({ serverUrl: "javascript:alert(1)", workspaceId: "ws" }, "/mentions/doc/doc_1"));
});

test("resource origin reuses native context or journal identity without checking business permissions or substituting the current workspace", async () => {
  let context: { serverUrl: string; workspaceId: string } | undefined = { serverUrl: "https://original.example", workspaceId: "original" };
  let reads = 0;
  let bindings = [{ dshSessionId: "s1", syncServerUrl: "https://old.example", syncWorkspaceId: "old" }];
  const service = {
    runtimeBridge: { getSessionContext(id: string) { assert.equal(id, "s1"); return context; } },
    async listBindings() { reads++; return bindings; },
    get configStore(): never { throw new Error("Current selection is not the resource origin"); },
  } as unknown as LoopDshService;
  assert.deepEqual(await LoopDshService.prototype.sessionResourceOrigin.call(service, "s1"), context);
  assert.equal(reads, 0);
  context = undefined;
  assert.deepEqual(await LoopDshService.prototype.sessionResourceOrigin.call(service, "s1"), { serverUrl: "https://old.example", workspaceId: "old" });
  bindings = [...bindings, { dshSessionId: "s1", syncServerUrl: "https://other.example", syncWorkspaceId: "other" }];
  await assert.rejects(LoopDshService.prototype.sessionResourceOrigin.call(service, "s1"), /workspace.*unavailable/);
  bindings = [{ dshSessionId: "other-session", syncServerUrl: "https://old.example", syncWorkspaceId: "old" }];
  await assert.rejects(LoopDshService.prototype.sessionResourceOrigin.call(service, "s1"), /workspace.*unavailable/);
});
