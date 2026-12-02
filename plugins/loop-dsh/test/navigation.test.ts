import assert from "node:assert/strict";
import test from "node:test";
import { apply, loopReferencePageAddress } from "../src/client.js";
import { loopPages, loopPanelId, loopPageUrl, loopPageFrameName } from "../src/navigation.js";

test("Loop navigation registers all targets but only Tasks in the sidebar, and disposal preserves unrelated pages", () => {
  const entries: Array<Record<string, unknown>> = [];
  const cleanups: Array<() => unknown> = [];
  let activePanelId: string | null = "plugins";
  let rule: unknown, opened: unknown;
  const ctx = {
    effect(setup: () => (() => unknown) | undefined) { const cleanup = setup(); if (cleanup) cleanups.push(cleanup); },
    locale: { register: () => () => {}, bind: () => (key: string) => key },
    slots: { inject: (_name: string, setup: () => unknown) => setup(), register: (options: object) => entries.push(options as Record<string, unknown>) },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId }), subscribe: () => () => {} }, selectPanel(id: string | null) { activePanelId = id; } },
    inputTriggers: { registerSource: () => () => {} }, sidebarRightTabs: { register: () => () => {} },
    uiConversation: { userText: { register(value: unknown) { rule = value; return () => { rule = undefined; }; } } },
    sidebarRight: { openResource(address: string, options?: object) { assert.ok(address.startsWith("dsh-resource://"), "DSH only accepts resource addresses"); opened = options ? { address, options } : address; } },
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
  };
  apply(ctx as unknown as Parameters<typeof apply>[0]);
  assert.deepEqual(entries.filter(e => e.name === "sidebar.panellist").map(e => e.id), [loopPanelId(loopPages[0])]);
  assert.deepEqual(entries.filter(e => e.name === "main").map(e => e.key), loopPages.map(loopPanelId));
  assert.equal(entries.filter(e => e.name === "sidebar.panellist.actions").length, 1);
  assert.ok(rule);
  const reference = entries.find(e => e.key === "loop-resource")!;
  const { openReference } = (reference.inject as (id: string) => { openReference(url: string): void })("session-one");
  openReference("/mentions/user/person");
  assert.equal(opened, "dsh-resource://file/session/session-one//mentions/user/person");
  openReference("https://loop.test/w/ws/mentions/kb/one");
  assert.deepEqual(opened, { address: `dsh-resource://loop/reference/${encodeURIComponent("https://loop.test/w/ws/mentions/kb/one")}`, options: { kind: "loop-reference" } });
  assert.deepEqual(loopReferencePageAddress((opened as { address: string }).address), {
    url: "https://loop.test/w/ws/mentions/kb/one", serverUrl: "https://loop.test",
  });
  assert.equal(loopReferencePageAddress("dsh-resource://loop/reference/%FF"), undefined);
  assert.equal(loopReferencePageAddress("dsh-resource://loop/reference/javascript%3Aalert(1)"), undefined);
  cleanups.forEach(dispose => dispose());
  assert.equal(rule, undefined);
  assert.equal(activePanelId, "plugins");
  activePanelId = loopPanelId(loopPages[1]);
  cleanups.forEach(dispose => dispose());
  assert.equal(activePanelId, null);
});

test("Loop pages retain the selected server base path and workspace without transferring credentials", () => {
  for (const page of loopPages) {
    const url = new URL(loopPageUrl({ serverUrl: "https://loop.example/base/", workspaceId: "workspace" }, page));
    assert.equal(url.pathname, `/base/w/workspace${page.path}`);
    assert.equal(url.search, ""); assert.equal(url.username, ""); assert.equal(url.password, "");
  }
  // Loop's enableBrowserCookieSession reads this window.name on initial load
  // and reload; ordinary Strict cookies cannot authenticate an embedded page.
  assert.deepEqual(JSON.parse(loopPageFrameName("https://loop.example/base/").slice("__loop_external_page__:".length)), {
    mode: "oauth-page", entry: "/base/external-page-session.html",
  });
});
