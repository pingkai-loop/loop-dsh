import assert from "node:assert/strict";
import test from "node:test";
import { localWorkspace } from "../src/workspace-routing.js";

test("default and unassigned sessions remain standalone, independent of names", () => {
  const entries = [
    { id: "default-id", title: "Renamed default", path: "/default", sessionIds: ["default-session"] },
    { id: "ordinary-id", title: "default-workspace", path: "/ordinary", sessionIds: ["ordinary-session"] },
  ];
  const ctx = { get: (key: string) => key === "workspaceRegistry" ? { list: () => entries } :
    key === "storageDomain" ? { get: () => ({ global: { get: () => ({ initialized: true, defaultWorkspaceId: "default-id" }) } }) } : undefined };
  assert.deepEqual(localWorkspace(ctx, "default-session"), { kind: "standalone" });
  assert.deepEqual(localWorkspace(ctx, "unassigned", "/unregistered"), { kind: "standalone" });
  assert.deepEqual(localWorkspace(ctx, "ordinary-session"), { kind: "channel", id: "ordinary-id", name: "default-workspace", cwd: "/ordinary" });
  entries[1]!.title = "Renamed channel workspace";
  assert.equal((localWorkspace(ctx, "ordinary-session") as { id: string }).id, "ordinary-id");
  // A newly created session can be observed before its registry membership
  // event; the canonical header directory resolves the same workspace.
  assert.deepEqual(localWorkspace(ctx, "new-session", "/default"), { kind: "standalone" });
  assert.equal(localWorkspace(ctx, "new-session", "/ordinary").kind, "channel");
});

test("a missing registry is not mistaken for a standalone session", () => {
  assert.throws(() => localWorkspace({ get: () => undefined }, "session"), /workspaces are still loading/);
});
