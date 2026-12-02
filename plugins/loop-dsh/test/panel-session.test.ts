import assert from "node:assert/strict";
import test from "node:test";
import { PanelSession } from "../src/panel-session.js";

test("only a completed embedded authorization pairs this browser with the current connection", () => {
  let value: string | null = null;
  const storage = { getItem: () => value, setItem: (_key: string, next: string) => { value = next; } };
  const session = new PanelSession(storage);
  session.connected("upgraded-cli-binding");
  assert.equal(session.matches("upgraded-cli-binding"), false);
  session.authorizing("one");
  session.connected("different");
  assert.equal(session.matches("different"), false);
  session.connected("one");
  session.observePrincipal("one", "alice");
  const restarted = new PanelSession(storage);
  assert.equal(restarted.matches("one"), true);
  restarted.observePrincipal("stale-frame", "bob");
  restarted.clear("stale-frame");
  assert.equal(restarted.matches("one"), true);
  restarted.observePrincipal("one", "bob");
  assert.equal(restarted.matches("one"), false);
  restarted.authorizing("two");
  restarted.connected("two");
  restarted.clear("two");
  assert.equal(new PanelSession(storage).matches("two"), false);
});
