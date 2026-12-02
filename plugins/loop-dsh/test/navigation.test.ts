import assert from "node:assert/strict";
import test from "node:test";
import { apply, loopReferencePageAddress } from "../src/client.js";
import { loopPages, loopPanelId, loopPageUrl } from "../src/navigation.js";

test("Loop navigation registers all targets but only Tasks in the sidebar, and disposal preserves unrelated pages", async (t) => {
  const entries: Array<Record<string, unknown>> = [];
  const cleanups: Array<() => unknown> = [];
  let activePanelId: string | null = "plugins";
  let rule: unknown, opened: unknown;
  const urls: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { protocol: "dsh-app:" }, open(url: string) { urls.push(url); return null; },
  } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window"); });
  let notify = () => {};
  const binding = { serverUrl: "https://loop.test", workspaceId: "current" };
  const ctx = {
    effect(setup: () => (() => unknown) | undefined) { const cleanup = setup(); if (cleanup) cleanups.push(cleanup); },
    locale: { register: () => () => {}, bind: () => (key: string) => key },
    slots: { inject: (_name: string, setup: () => unknown) => setup(), register: (options: object) => entries.push(options as Record<string, unknown>) },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId }), subscribe: (listener: () => void) => { notify = listener; return () => {}; } }, selectPanel(id: string | null) { activePanelId = id; } },
    inputTriggers: { registerSource: () => () => {} }, sidebarRightTabs: { register: () => () => {} },
    uiConversation: { userText: { register(value: unknown) { rule = value; return () => { rule = undefined; }; } } },
    sidebarRight: { openResource(address: string, options?: object) { assert.ok(address.startsWith("dsh-resource://"), "DSH only accepts resource addresses"); opened = options ? { address, options } : address; } },
    connection: { rpc: { call: async (_channel: string, endpoint: string) => ({ ok: true, value: endpoint === "session-resource-origin" ? { serverUrl: "https://loop.test", workspaceId: "original" } : { status: {config: { binding, enabled: true }}, login: { phase: "idle" } } }) } },
  };
  apply(ctx as unknown as Parameters<typeof apply>[0]);
  assert.deepEqual(entries.filter(e => e.name === "sidebar.panellist").map(e => e.id), [loopPanelId(loopPages[0])]);
  assert.deepEqual(entries.filter(e => e.name === "main").map(e => e.key), loopPages.map(loopPanelId));
  assert.equal(entries.filter(e => e.name === "sidebar.panellist.actions").length, 1);
  assert.ok(rule);
  const reference = entries.find(e => e.key === "loop-resource")!;
  const { openReference } = (reference.inject as (id: string) => { openReference(url: string): void })("session-one");
  openReference("/mentions/user/person");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(urls.pop(), "https://loop.test/w/original/mentions/user/person");
  openReference("https://loop.test/w/ws/mentions/kb/one");
  assert.equal(urls.pop(), "https://loop.test/w/ws/mentions/kb/one");
  assert.equal(opened, undefined);
  const activation = { isActive: false };
  t.mock.getter(globalThis, "navigator", () => ({ userActivation: activation }) as Navigator);
  activePanelId = loopPanelId(loopPages[1]); notify();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(urls, [], "restoring a saved panel must not open a browser tab");
  activation.isActive = true;
  for (const page of loopPages) {
    activePanelId = loopPanelId(page); notify(); notify();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(urls.splice(0), [loopPageUrl(binding, page)]);
  }
  activePanelId = "plugins"; notify();
  assert.deepEqual(loopReferencePageAddress("dsh-resource://loop/reference/"+encodeURIComponent("https://loop.test/w/ws/mentions/kb/one")), {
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
});
