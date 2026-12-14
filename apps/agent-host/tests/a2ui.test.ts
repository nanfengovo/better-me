import assert from "node:assert/strict";
import { test } from "node:test";
import { answerA2uiFunctions, continueA2ui } from "../src/kernel/a2ui-session.js";
import { freeChatPrompt, parseFreeChatWire } from "../src/kernel/free-chat.js";
import {
  A2UI_BASIC, A2UI_CAPABILITIES, A2UI_TASK, A2uiCardSchema, A2uiSubmissionSchema,
  compileLocalChatContext, validA2uiSubmission, validChatMaterial, type ChatMessage, type FreeChatTask,
} from "@better-me/agent-contracts";

const version = "1.0";
const surfaceId = "choices";
const root = { id: "root", component: "Button", child: "label", action: { event: { name: "confirm", context: { value: { "@path": "/value" } } } } };
const createSurface = { surfaceId, catalogId: A2UI_BASIC, sendDataModel: true, components: [root, { id: "label", component: "Text", text: "OK" }] };
const card = { type: "a2ui" as const, messages: [{ version, createSurface }] };
const reply: ChatMessage = { id: "assistant", role: "assistant", content: "选择", actions: [card] };
const action = { surfaceId, name: "confirm", sourceComponentId: "root", context: { value: 3 }, timestamp: "2026-12-12T00:00:00Z" };
const submission = {
  replyId: reply.id, actionIndex: 0, messages: [{ version, action }],
  a2uiRendererCapabilities: A2UI_CAPABILITIES,
  a2uiRendererDataModel: { version: "1.0" as const, surfaces: { choices: { value: 3 } } },
};
test("A2UI checks the active catalog, component and latest reply, including opt-in surface data", () => {
  assert.ok(A2uiCardSchema.safeParse(card).success);
  assert.ok(A2uiSubmissionSchema.safeParse(submission).success);
  assert.ok(validA2uiSubmission(reply, submission));
  for (const change of [{ name: "approve_resume" }, { sourceComponentId: "label" }, { surfaceId: "other" }]) {
    assert.ok(!validA2uiSubmission(reply, { ...submission, messages: [{ version, action: { ...action, ...change } }] }));
  }
  assert.ok(!validA2uiSubmission(reply, { ...submission, a2uiRendererDataModel: undefined }));
  assert.ok(!validA2uiSubmission(reply, { ...submission, replyId: "prior" }));
  assert.ok(!validA2uiSubmission(reply, { ...submission, a2uiRendererDataModel: { version, surfaces: { choices: {}, other: {} } } }));
  const messages: ChatMessage[] = [reply, { id: "r", role: "user", content: "A2UI", a2ui: submission }];
  assert.ok(validChatMaterial({ messages }));
  assert.ok(!validChatMaterial({ messages: messages.slice(1) }));
});
test("A2UI rejects ambiguous envelopes, stale surfaces, unbounded graphs and unsafe pointers", () => {
  const update = { surfaceId, path: "/items", value: [1] };
  for (const message of [
    { version: "0.9", updateDataModel: update }, { version, createSurface },
    { version, deleteSurface: { surfaceId }, updateDataModel: update },
    { version, updateDataModel: { ...update, path: "/constructor/value" } },
    { version, updateDataModel: { ...update, path: "/items/999999999" } },
    { version, updateDataModel: { ...update, value: "x".repeat(132000) } },
    { version, updateComponents: { surfaceId, components: [{ ...root, child: "root" }] } },
    { version, updateComponents: { surfaceId, components: [{ id: "label", component: "WebView" }] } },
    { version, createSurface: { surfaceId: "bad", catalogId: "https://untrusted.example" } },
  ]) assert.ok(!A2uiCardSchema.safeParse({ ...card, messages: [...card.messages, message] }).success);
  const closed = { type: card.type, messages: [...card.messages, { version, deleteSurface: { surfaceId } }] };
  assert.ok(A2uiCardSchema.safeParse(closed).success);
  assert.ok(!validA2uiSubmission({ ...reply, actions: [closed] }, submission));
  assert.ok(!A2uiCardSchema.safeParse({ ...closed, messages: [...closed.messages, { version, updateDataModel: update }] }).success);
});

test("A2UI resumes only after a correlated return, with latest model before deltas, without replaying RPC", () => {
  const oldCall = { version, callRendererFunction: { surfaceId, functionCallId: "old", callFunction: { "@call": "length", catalogId: A2UI_BASIC } } };
  const old = { ...reply, actions: [{ ...card, messages: [...card.messages, oldCall] }] };
  const user: ChatMessage = { id: "r", role: "user", content: "A2UI", a2ui: submission };
  const delta = { type: "a2ui", messages: [{ version, updateDataModel: { surfaceId, path: "/confirmed", value: true } }] };
  assert.throws(() => parseFreeChatWire(continueA2ui(delta, [old])));
  const result = parseFreeChatWire(continueA2ui(delta, [old, user]));
  assert.ok(result.kind === "reply" && result.actions?.[0]?.type === "a2ui");
  assert.deepEqual(result.actions[0].messages, [...card.messages, { version, updateDataModel: { surfaceId, path: "/", value: { value: 3 } } }, ...delta.messages]);
  assert.throws(() => continueA2ui({ type: "a2ui", messages: [{ version, agentFunctionResponse: { functionCallId: "unmatched", value: 1 } }] }, [old, user]));
});
test("local context includes confirmed renderer answers only in the current sharing scope", () => {
  const user: ChatMessage = { id: "r", role: "user", content: "A2UI", a2ui: submission };
  const input = { messages: [reply, user], referenceDate: "2026-12-12", memoryPrefix: "", windowTokens: 16384 };
  assert.match(compileLocalChatContext(input).prompt, /a2uiRendererDataModel/);
  assert.doesNotMatch(compileLocalChatContext({ ...input, messages: [...input.messages, { id: "new", role: "user", content: "撤回" }], scopeStartId: "new" }).prompt, /a2uiRendererDataModel|confirm/);
});

test("ordinary non-local chat after an incremental update cannot re-send confirmed surface data", () => {
  const user: ChatMessage = { id: "r", role: "user", content: "A2UI", a2ui: {
    ...submission, a2uiRendererDataModel: { version, surfaces: { choices: { value: "private-answer-789" } } },
  } };
  const updated = parseFreeChatWire(continueA2ui({ type: "a2ui", messages: [
    { version, updateDataModel: { surfaceId, path: "/done", value: true } },
  ] }, [reply, user]));
  assert.ok(updated.kind === "reply" && updated.actions?.length);
  const messages = [reply, user, { ...reply, id: "update", actions: updated.actions }, { id: "new", role: "user", content: "unrelated question" }];
  const task = { kind: "free_chat", turn: 3, events: [], runtimeBinding: { provider: "openai-compatible" }, conversation: { messages } } as unknown as FreeChatTask;
  for (const key of ["surfaceUpdate", "beginRendering", "createSurface", "updateComponents", "updateDataModel", "deleteSurface", "\\u0063reateSurface"]) {
    const output = `{"${key}":{"surfaceId":"hidden-external-session"}}`;
    const recent = [{ kind: "free_chat_output", turn: 2, output }];
    assert.doesNotMatch(freeChatPrompt(task, recent), /hidden-external-session/, key);
    assert.equal(recent[0].output, output);
  }
  assert.ok(!freeChatPrompt(task, []).includes("private-answer-789"));
});

test("nested templates are bounded after both create and late model updates", () => {
  const components = [
    { component: "Column", id: "root", children: { componentId: "line", path: "/items" } },
    { component: "Row", id: "line", children: { componentId: "name", path: "/items" } },
    { component: "Text", id: "name", text: "ok" },
  ];
  const start = { version, createSurface: { ...createSurface, components, dataModel: { items: [1, 2] } } };
  const candidate = { type: "a2ui", messages: [start] };
  assert.ok(A2uiCardSchema.safeParse(candidate).success);
  const dataModel = { items: Array(50).fill(1) };
  assert.ok(!A2uiCardSchema.safeParse({ ...candidate, messages: [{ version, createSurface: { ...start.createSurface, dataModel } }] }).success);
  assert.ok(!A2uiCardSchema.safeParse({ ...candidate, messages: [start, { version, updateDataModel: { surfaceId, value: dataModel } }] }).success);
});

test("a second submission supersedes the first snapshot before model dispatch and checkpoint persistence", () => {
  const first = { ...reply, actions: [{ ...card, messages: [...card.messages,
    { version, updateDataModel: { surfaceId, path: "/", value: { value: "superseded-791" } } },
  ] }] };
  const user: ChatMessage = { id: "u2", role: "user", content: "A2UI", a2ui: submission };
  assert.ok(validChatMaterial({ messages: [first, user] }));
  assert.ok(!validChatMaterial({ messages: [first, { ...user, content: "other text" }] }));
  const task = { kind: "free_chat", turn: 2, events: [], runtimeBinding: { provider: "openai-compatible" }, conversation: { messages: [first, user] } } as unknown as FreeChatTask;
  assert.doesNotMatch(freeChatPrompt(task, []), /superseded-791/);
  const merged = continueA2ui({ type: "a2ui", messages: [
    { version, updateDataModel: { surfaceId, path: "/done", value: true } },
  ] }, task.conversation.messages);
  assert.doesNotMatch(JSON.stringify(merged), /superseded-791/);
});

test("task RPC preserves call IDs, denies undeclared actions and blocks unmatched nested responses", () => {
  const input = (name: string) => ({ ...submission, messages: [
    { version, callAgentFunction: { surfaceId, functionCallId: "f", callFunction: { "@call": name, catalogId: A2UI_TASK, args: {} } } },
  ] });
  assert.deepEqual(answerA2uiFunctions({ turn: 3, reply }, input("taskTurn")), [
    { version, agentFunctionResponse: { functionCallId: "f", value: "3" } },
  ]);
  assert.match(JSON.stringify(answerA2uiFunctions({ turn: 3, reply }, input("adopt"))), /INVALID_FUNCTION_CALL/);
  assert.throws(() => answerA2uiFunctions({ turn: 3, reply }, { ...submission, replyId: "different" }));
  const value = { type: "a2ui", messages: [{ version, agentFunctionResponse: { functionCallId: "none", value: true } }] };
  assert.throws(() => continueA2ui({ kind: "reply", content: JSON.stringify(value) }, []));
});
