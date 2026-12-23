import assert from "node:assert/strict";
import test from "node:test";
import { createLoopMessageDefinition, LOOP_MESSAGE_KIND, LoopMessageNodeView, parseLoopMessageDisplay } from "../src/client.js";
import type { ReactElement } from "react";

test("Loop-dispatched user messages claim a visible Loop message node", () => {
  const definition = createLoopMessageDefinition();
  const event = {
    type: "user/message", seq: 534, time: 1797258221428,
    data: {
      id: "dsh-msg-1", role: "user",
      content: [{ type: "text", text: "Thread context...\\n预期行为可以保留" }],
      source: {
        kind: "loop-runtime", clientInputId: "msg-1", agentId: "agt_self", loopScopeKey: "scope",
        sourceSessionReply: { scopeId: "chn", subscriptionGeneration: 1 },
      },
    },
  };
  assert.equal(definition.match({ ...event, data: { ...event.data, source: { kind: "user" } } }), null);
  assert.equal(definition.match({ ...event, type: "assistant/message" }), null);
  assert.deepEqual(definition.match(event), { id: "dsh-msg-1", role: "start", exclusive: true });

  const state = definition.start({}, { event });
  assert.equal(state.seq, 534);
  assert.equal(state.content[0]?.text, "Thread context...\\n预期行为可以保留");
  assert.equal(state.source.kind, "loop-runtime");
  assert.equal(state.source.clientInputId, "msg-1");

  const node = definition.buildViewNode({
    key: "loop-message:dsh-msg-1", id: "dsh-msg-1", state,
    start: { location: { kind: "step", step: { step: 1 } } },
  }) as Record<string, unknown>;
  assert.equal(node.kind, LOOP_MESSAGE_KIND);
  assert.equal(node.target, "chat");
  assert.equal(node.visibility, "visible");
  assert.equal(node.groupTree, "exchange");
  assert.equal(node.anchorSeq, 534);

  const later = definition.buildViewNode({
    key: "loop-message:dsh-msg-2", id: "dsh-msg-2", state,
    start: { location: { kind: "step", step: { step: 2 } } },
  }) as Record<string, unknown>;
  assert.equal(later.groupTree, "input");
});

test("Loop message renderer shows the stored message text", () => {
  const raw = [
    'Thread context: call mcp__loop__message_history_read(target="#review-pkcloud:b3c0bafb", limit=20) if needed.',
    "",
    "[target=#review-pkcloud:b3c0bafb msg=cbe714b332fc01651af21834933fc451 time=2026-12-14T22:31:30+08:00] @黄少涛: loop消息",
    "thread root:",
    "- [msg=b3c0bafb time=2026-12-14T14:07:58Z] @黄少涛: test2",
    "thread history: 17 earlier replies omitted",
    "",
    'Reply to exact target "#review-pkcloud:b3c0bafb": call mcp__loop__message_send(target="#review-pkcloud:b3c0bafb", content="...") before writing local/final prose; otherwise stop. Do not write it as plain output, which is not posted.',
  ].join("\n");
  assert.deepEqual(parseLoopMessageDisplay(raw), { sender: "@黄少涛", text: "loop消息" });
  assert.deepEqual(parseLoopMessageDisplay("plain message"), { text: "plain message" });
  assert.equal(
    parseLoopMessageDisplay("[target=#general msg=1 time=t] @甲: 第一行\n第二行\nthread history: 1 earlier reply omitted").text,
    "第一行\n第二行",
  );
  const element = LoopMessageNodeView({
    label: "Loop 消息",
    node: {
      data: {
        seq: 1, time: 2, source: { kind: "loop-runtime" },
        content: [{ type: "text", text: raw }],
      },
    },
  }) as ReactElement<{ children: unknown[] }>;
  assert.equal(element.type, "section");
  const texts: unknown[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") texts.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object" && "props" in value) {
      visit((value as { props: { children?: unknown } }).props.children);
    }
  };
  visit(element.props.children);
  assert.ok(texts.includes("Loop@黄少涛"));
  assert.ok(texts.includes("loop消息"));
  assert.ok(!texts.includes("Loop 消息"));
  assert.ok(!texts.some(text => typeof text === "string" && /Thread context|thread root|Reply to exact target/.test(text)));
});
