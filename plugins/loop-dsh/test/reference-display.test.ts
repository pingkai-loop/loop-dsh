import assert from "node:assert/strict";
import test from "node:test";
import { loopReferenceRule } from "../src/resource-links.js";
import { serializeCatalogReference } from "../src/catalog.js";
import { LoopReferenceChip } from "../src/client.js";
import type { ReactElement } from "react";

test("sent references render names while keeping full canonical identities and adjacent text", () => {
  const identity = { serverUrl: "https://loop.test", workspaceId: "ws", agentId: "self" };
  const references = [
    serializeCatalogReference({ kind: "agents", identity, entry: { id: "one", name: "wan_ds" } }, identity),
    "[@同事](/mentions/user/two)",
    serializeCatalogReference({ kind: "knowledge", identity, entry: { id: "kb-(1)", name: "资料 [甲] *注*" } }, identity),
    "[文档](https://loop.test/w/ws/mentions/kb/kb1/doc/doc1)",
    "[新资源](https://loop.test/w/ws/mentions/future/id)",
  ];
  const text = "请参考 " + references.join("") + " 一起处理。";
  const nodes = []; let from = 0;
  for (let node = loopReferenceRule.match(text, from); node; node = loopReferenceRule.match(text, from)) {
    nodes.push(node); from = node.end;
  }
  assert.deepEqual(nodes.map(n => n.data.label), ["wan_ds", "@同事", "资料 [甲] *注*", "文档", "新资源"]);
  assert.deepEqual(nodes.map(n => text.slice(n.start, n.end)), references);
  assert.match(nodes[2]!.data.url, /kb-%281%29/);
  let opened = "";
  const chip = LoopReferenceChip({ node: nodes[0]!, interactive: true, openReference: url => { opened = url; } }) as ReactElement<{ onClick(event: object): void; children: unknown[] }>;
  assert.equal(chip.type, "button");
  assert.equal(chip.props.children[1], "wan_ds");
  chip.props.onClick({ detail: 0 }); // keyboard activation
  assert.equal(opened, nodes[0]!.data.url);
  assert.equal((LoopReferenceChip({ node: nodes[0]!, interactive: false, openReference() { throw Error("preview must not navigate"); } }) as ReactElement).type, "span");
});

test("ordinary links, malformed references and unsafe URLs remain original text", () => {
  for (const text of ["[docs](https://example.test/docs)", "[x](javascript:alert(1))", "[x](//loop.test/w/ws/mentions/agent/a)",
    "[x](https://secret@loop.test/w/ws/mentions/agent/a)", "[x](/mentions/agent/%FF)", "[x](/mentions/agent/a?token=x)",
    "[x](/mentions/agent/%00)", "![image](/mentions/agent/a)", "\\[escaped](/mentions/agent/a)"]) {
    assert.equal(loopReferenceRule.match(text, 0), undefined, text);
  }
});
