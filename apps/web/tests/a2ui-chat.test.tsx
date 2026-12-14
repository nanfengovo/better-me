import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, afterEach, test } from "node:test";
import { Window } from "happy-dom";
import { A2UI_BASIC, A2UI_CAPABILITIES, careerRuntimeBinding, FREE_CHAT_DEFAULT_BUDGET, type A2uiSubmission, type FreeChatTask } from "@better-me/agent-contracts";
import { activatePrincipal } from "../src/lib/identity";
import type { AgentChatRequest, ChatMessage } from "../src/services/agent-client";
import { createFreeChatTaskClient, defaultFreeChatTaskClient, FreeChatTaskError } from "../src/services/free-chat-task-client";

const owner = { id: "11111111-1111-4111-8111-111111111111", username: "synthetic", displayName: "Synthetic" };
const config = { provider: "ollama" as const, baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 };
const runtime = { kind: "model" as const, modelSettings: config };
const taskId = "ct_" + "b".repeat(32);
const now = "2026-12-12T09:00:00.000Z";
const request = { id: "u1", role: "user" as const, content: "show a form" };
const card = { type: "a2ui" as const, messages: [
  { version: "1.0", createSurface: { surfaceId: "form", catalogId: A2UI_BASIC, sendDataModel: true } },
  { version: "1.0", updateComponents: { surfaceId: "form", components: [
    { id: "root", component: "Button", child: "label", action: { event: { name: "save" } } },
    { id: "label", component: "Text", text: "Submit" },
  ] } },
] };
const reply = { id: "a1", role: "assistant" as const, content: "Confirm", actions: [card], meta: {
  taskId, model: "fixture", provider: "ollama" as const, providerLabel: "Ollama",
  source: "agent-host" as const, status: "ready" as const, observedAt: now,
} };
const submission: A2uiSubmission = {
  replyId: reply.id, actionIndex: 0,
  messages: [{ version: "1.0", action: { surfaceId: "form", sourceComponentId: "root", name: "save", timestamp: now, context: {} } }],
  a2uiRendererCapabilities: A2UI_CAPABILITIES,
  a2uiRendererDataModel: { version: "1.0", surfaces: { form: { value: "synthetic-sensitive-value" } } },
};
const marker = { id: "u2", role: "user" as const, content: "A2UI" };
const submitted = { ...marker, a2ui: submission };
const followUp = { ...reply, id: "a2", content: "Received", actions: [] };
const args = { runtime, workspaceKey: "fixture", rootScopeKey: "fixture" };
const task: FreeChatTask = {
  kind: "free_chat", id: taskId, ownerId: owner.id, workspaceKey: "fixture", rootScopeKey: "fixture",
  objective: "Synthetic chat", status: "awaiting_answer", revision: 3, events: [], createdAt: now, updatedAt: now,
  sourceFingerprint: "synthetic-source", turn: 1, reply, conversation: { messages: [request, reply] },
  runtimeBinding: careerRuntimeBinding(runtime), budget: FREE_CHAT_DEFAULT_BUDGET, usage: { modelCalls: 1, toolCalls: 0, activeMs: 1 },
};

function transport(tasks: FreeChatTask[]) {
  activatePrincipal(owner);
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const client = createFreeChatTaskClient({ fetch: async (url, init) => {
    if (!init?.body) return Response.json({ tasks });
    const body = JSON.parse(String(init.body));
    writes.push({ path: new URL(String(url)).pathname, body });
    if (tasks.length !== 1 || !body.message) return Response.json({}, { status: 409 });
    const before = tasks[0]!;
    const next = { ...followUp, id: "a" + (before.turn + 1) };
    return Response.json({ task: { ...before, turn: before.turn + 1, revision: before.revision + 1,
      conversation: { messages: [...before.conversation.messages, body.message, next] }, reply: next } });
  } });
  return { client, writes };
}

afterEach(() => activatePrincipal(undefined));

test("A2UI dispatches exactly one answer on its own task and never updates context", async () => {
  const { client, writes } = transport([task]);
  const result = await client.send({ ...args, messages: [request, reply, submitted] });
  assert.equal(result.id, followUp.id);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.path, "/api/v1/agent/tasks/" + task.id + "/answer");
  assert.equal(writes[0]!.body.expectedRevision, 3);
  assert.equal(writes[0]!.body.contextUpdate, undefined);
  assert.deepEqual(writes[0]!.body.message, submitted);
});

test("A2UI never creates a task, answers an old reply, changes context or hands off", async () => {
  const checks: [FreeChatTask[], Partial<Parameters<ReturnType<typeof transport>["client"]["send"]>[0]>][] = [
    [[], { messages: [submitted] }],
    [[task], { messages: [request, { ...reply, meta: undefined }, submitted] }],
    [[task], { messages: [request, reply, { ...submitted, requestedAction: "resume_proposal" }] }],
    [[task], { messages: [request, reply, { ...submitted, references: [{ type: "resume_text", text: "x", sourceLabel: "test" }] }] }],
    [[task], { messages: [request, reply, { ...submitted, a2ui: { ...submission, actionIndex: 2 } }] }],
    [[task], { messages: [request, reply, { ...submitted, a2ui: { ...submission, replyId: "old" } }] }],
    [[task], { allowContextUpdate: true, context: { selectedText: "changed" } }],
    [[task], { runtime: { ...runtime, modelSettings: { ...config, model: "new" } } }],
    [[task], { runtime: { ...runtime, modelSettings: { ...config, model: "new" } }, handoffTaskId: taskId }],
    [[{ ...task, reply: followUp }], {}],
    [[{ ...task, status: "paused" }], {}],
  ];
  for (const [index, [tasks, changes]] of checks.entries()) {
    const { client, writes } = transport(tasks);
    await assert.rejects(client.send({ ...args, messages: [request, reply, submitted], ...changes }), FreeChatTaskError);
    assert.deepEqual(writes, [], "unexpected write in scenario " + index);
  }
});

test("A2UI rejects calendar rollover and recommends starting a new conversation without writing", async () => {
  const { client, writes } = transport([{ ...task, conversation: {
    ...task.conversation, context: { workspaceSignals: { referenceDate: "2026-12-11" } },
  } }]);
  await assert.rejects(client.send({ ...args, messages: [request, reply, submitted], allowContextUpdate: true,
    context: { workspaceSignals: { referenceDate: "2026-12-12" } } }),
  error => error instanceof FreeChatTaskError && error.code === "conversation_scope_changed" && /日期.*新对话/.test(error.message));
  assert.deepEqual(writes, []);
});

test("redacted local history can continue but altered submitted data and plain text retries cannot impersonate it", async () => {
  const completed = { ...task, turn: 2, reply: followUp, conversation: { messages: [request, reply, submitted, followUp] } };
  const { client, writes } = transport([completed]);
  const next = { id: "u3", role: "user" as const, content: "continue" };
  const changed = { ...submitted, a2ui: { ...submission, a2uiRendererDataModel: { version: "1.0" as const, surfaces: { form: {} } } } };
  for (const messages of [[request, reply, changed, followUp, next], [request, reply, marker], [request, reply, changed]]) {
    await assert.rejects(client.send({ ...args, messages }), FreeChatTaskError);
  }
  assert.equal(writes.length, 0);
  await client.send({ ...args, messages: [request, reply, marker, followUp, next] });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]!.body.message, next);
});

registerHooks({ load(url, context, load) {
  return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : load(url, context);
} });
const dom = new Window({ url: "https://a2ui-synthetic.invalid/" });
const React = await import("react");
const descriptors = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({ React, window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Node: dom.Node, Element: dom.Element, CustomEvent: dom.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
  Document: dom.Document, ShadowRoot: dom.ShadowRoot, DocumentFragment: dom.DocumentFragment, NodeFilter: dom.NodeFilter,
  Event: dom.Event, MutationObserver: dom.MutationObserver, customElements: dom.customElements, CSSStyleSheet: dom.CSSStyleSheet,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  fetch: async () => { throw Error("No network in this test"); } })) {
  descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
}
const { createRoot } = await import("react-dom/client");
const { useAgentTaskRuntime } = await import("../src/lib/agent-task-runtime");
const { useAgentRouting } = await import("../src/lib/agent-routing");
const { useAdvisorChatSession } = await import("../src/components/agent-workspace/useAdvisorChatSession");
const { useCompanionChatSession } = await import("../src/components/agent-workspace/useCompanionChatSession");
const { useCompanionStorageAndTasks } = await import("../src/components/agent-workspace/useCompanionStorageAndTasks");
after(() => {
  dom.happyDOM.abort();
  for (const [key, original] of descriptors) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

for (const surface of ["advisor", "companion"] as const) {
  test(surface + " sends an isolated A2UI answer, retaining the draft even on failure and stop", async t => {
    activatePrincipal(owner);
    const root = createRoot(document.createElement("div"));
    const no = () => {};
    const writes: string[] = [];
    const unexpected = () => { writes.push("changed composer or started an unrelated action"); };
    const reference = { type: "resume_text" as const, text: "private selection", sourceLabel: "fixture" };
    const attachment = { name: "test.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" };
    const draft = "找职位并改简历";
    let messages: ChatMessage[] = [request, reply];
    const calls: AgentChatRequest[] = [];
    let complete!: (message: ChatMessage) => void;
    const pending = new Promise<ChatMessage>(resolve => { complete = resolve; });
    let mode = "error";
    let send: ReturnType<typeof useAdvisorChatSession>["handleSendMessage"];
    let stop: () => void;
    let restore: (taskId: string, replyId: string) => Promise<void>;
    let syncedHistory: ReturnType<typeof useCompanionStorageAndTasks>["syncedTaskHistoryRef"] | undefined;
    const sendChat = async (request: AgentChatRequest) => {
      calls.push(request);
      if (mode === "error") throw new FreeChatTaskError("stale", "task_revision_conflict");
      if (mode === "stop") return pending;
      return followUp;
    };
    const update = (change: React.SetStateAction<ChatMessage[]>) => {
      messages = typeof change === "function" ? change(messages) : change;
      if (messages.some(item => item.a2ui)) writes.push("sensitive result in local history");
    };
    function Advisor() {
      const state = useAdvisorChatSession({
        workspaceKey: "synthetic", jobKey: "synthetic-job", currentJob: null, llmConfig: config, sendChat,
        taskRuntime: useAgentTaskRuntime(config), chatRouting: useAgentRouting(), imageCapability: "unknown",
        hasCareerTaskConfig: true, openCareerTask: unexpected, onOpenJobSearch: unexpected, leftViewMode: "chat", showLeftPage: no,
        setRightPaneOpen: no, liveContext: React.useRef({ jobKey: "synthetic-job", matchKey: undefined, mounted: true }),
        messages, setMessages: update, inputMessage: draft, setInputMessage: unexpected, pendingAttachments: [attachment],
        setPendingAttachments: unexpected, pendingReferences: [reference], setPendingReferences: unexpected,
        setPendingChatId: no, chatComposerRef: React.useRef(null), composerDeckRef: React.useRef(null), chatEndRef: React.useRef(null),
        t: zh => zh,
      });
      send = state.handleSendMessage;
      stop = state.handleStopChat;
      restore = state.chatRowCallbacksRef.current.restoreA2ui!;
      return null;
    }
    function Companion() {
      const common = { workspaceKey: "synthetic", llmConfig: config, routing: useAgentRouting(), taskRuntime: useAgentTaskRuntime(config),
        setChatMessages: update, setChatDraft: unexpected, t: (zh: string) => zh };
      const storageAndTasks = useCompanionStorageAndTasks({ ...common, open: false, setChatNotice: no, setChatError: no,
        latestMessageId: messages.at(-1)?.id });
      const state = useCompanionChatSession({
        ...common, storageAndTasks, setOpen: no, setToolsExpanded: no, initialPending: false, saveRecoveryField: no,
        chatMessages: messages, chatDraft: draft, chatReferences: [reference], chatAttachments: [attachment], pendingAction: "visual_artifact",
        setChatReferences: unexpected, setChatAttachments: unexpected, onOpenJobSearch: unexpected, imageCapability: "unknown",
        chatThreadRef: React.useRef(null), chatComposerRef: React.useRef(null), chatAutoScrollRef: React.useRef(true), sendChat,
      });
      restore = storageAndTasks.handleSyncTaskHistory;
      syncedHistory = storageAndTasks.syncedTaskHistoryRef;
      send = state.handleSendChat;
      stop = state.handleStopChat;
      return null;
    }
    try {
      await React.act(async () => root.render(React.createElement(surface === "advisor" ? Advisor : Companion)));
      await React.act(async () => {
        assert.equal(await send("A2UI", { a2ui: { ...submission, replyId: "stale" } }), false);
        assert.equal(await send("A2UI", { a2ui: submission, authorizeResumeShare: true }), false);
      });
      assert.equal(calls.length, 0);
      await React.act(async () => { assert.equal(await send("A2UI", { a2ui: submission }), false); });
      assert.deepEqual([...messages], [request, reply]);
      await React.act(async () => {
        mode = "stop";
        const interrupted = send("A2UI", { a2ui: submission });
        stop();
        complete(followUp);
        assert.equal(await interrupted, false);
      });
      assert.deepEqual([...messages], [request, reply]);
      mode = "success";
      await React.act(async () => { assert.equal(await send("A2UI", { a2ui: submission }), true); });
      assert.equal(messages.at(-2)?.content, "A2UI");
      assert.equal(messages.at(-1)?.id, followUp.id);
      assert.deepEqual(writes, []);
      assert.equal(calls.length, 3);
      for (const call of calls) {
        assert.equal(call.allowContextUpdate, false);
        assert.equal(call.handoffTaskId, undefined);
        assert.equal(call.clarificationReplyTo, undefined);
        const latest = call.messages.at(-1)!;
        assert.equal(latest.content, "A2UI");
        assert.deepEqual(latest.a2ui, submission);
        assert.equal(latest.submittedA2ui, undefined);
        assert.equal(latest.attachments, undefined);
        assert.equal(latest.references, undefined);
        assert.equal(latest.requestedAction, undefined);
        assert.ok(!JSON.stringify(call).includes(draft));
      }
      assert.ok(!JSON.stringify(messages).includes("synthetic-sensitive-value"));
      assert.equal(messages.at(-2)?.submittedA2ui, true);

      const otherCard = { type: "company_card" as const, companyName: "Synthetic" };
      const mixed = { ...followUp, actions: [otherCard, card] };
      const local: ChatMessage[] = [request, reply, { ...marker, submittedA2ui: true as const },
        { ...mixed, actions: [otherCard, { type: "a2ui" as const }] }];
      messages = local;
      const current = { ...task, turn: 2, rootScopeKey: calls[2]!.rootScopeKey, workspaceKey: calls[2]!.workspaceKey,
        conversation: { messages: [request, reply, submitted, mixed] }, reply: mixed };
      let result = current;
      let duringRead: (() => void | Promise<void>) | undefined;
      const get = t.mock.method(defaultFreeChatTaskClient, "get", async (id: string) => {
        assert.equal(id, task.id);
        await duringRead?.();
        return result;
      });
      await React.act(async () => root.render(React.createElement(surface === "advisor" ? Advisor : Companion)));
      assert.equal(get.mock.calls.length, 0);
      for (const mismatch of [{ id: "other" }, { workspaceKey: "other" }, { ownerId: "other" },
        { rootScopeKey: "other" }, { status: "paused" as const }, { reply: { ...mixed, id: "other" } }]) {
        result = { ...current, ...mismatch };
        await React.act(async () => restore(task.id, mixed.id));
        assert.deepEqual(messages, local);
      }
      result = current;
      duringRead = () => activatePrincipal({ ...owner, id: "22222222-2222-4222-8222-222222222222" });
      await React.act(async () => restore(task.id, mixed.id));
      assert.deepEqual(messages, local);
      activatePrincipal(owner);
      let finishRead!: () => void;
      duringRead = () => new Promise<void>(resolve => { finishRead = resolve; });
      let delayed!: Promise<void>;
      await React.act(async () => { delayed = restore(task.id, mixed.id); });
      const switched: ChatMessage[] = [{ ...request, id: "another-turn" }];
      messages = switched;
      await React.act(async () => root.render(React.createElement(surface === "advisor" ? Advisor : Companion)));
      await React.act(async () => { finishRead(); await delayed; });
      assert.deepEqual(messages, switched);
      assert.ok(!syncedHistory?.current);
      messages = local;
      await React.act(async () => root.render(React.createElement(surface === "advisor" ? Advisor : Companion)));
      duringRead = undefined;
      await React.act(async () => restore(task.id, mixed.id));
      assert.deepEqual(messages.at(-1)?.actions, [otherCard, card]);
      assert.equal(messages.at(-2)?.submittedA2ui, true);
      assert.equal(messages.at(-2)?.a2ui, undefined);
      assert.equal(calls.length, 3, "sync must never invoke the model");
      assert.deepEqual(writes, []);
      const second = { ...submission, replyId: mixed.id, actionIndex: 1 };
      await React.act(async () => root.render(React.createElement(surface === "advisor" ? Advisor : Companion)));
      await React.act(async () => { assert.equal(await send("A2UI", { a2ui: second }), true); });
      assert.deepEqual(calls.at(-1)?.messages.at(-1)?.a2ui, second);
      assert.deepEqual(writes, []);
    } finally {
      await React.act(async () => root.unmount());
    }
  });
}

test("synthetic Host round trip preserves the task and redacts historical results from the next turn", async t => {
  const { chatHost } = await import("./fixtures/free-chat-host");
  const { sendAgentChat } = await import("../src/services/agent-client");
  const prompts: string[] = [];
  const host = await chatHost(t, async prompt => {
    prompts.push(prompt);
    return JSON.stringify({ kind: "reply", content: "synthetic reply " + prompts.length, actions: prompts.length === 1 ? [card] : prompts.length === 2 ? [
      { type: "a2ui", messages: [{ version: "1.0", updateDataModel: { surfaceId: "form", path: "/done", value: true } }] },
    ] : [] });
  });
  const shared = { workspaceKey: "synthetic-a2ui", rootScopeKey: "synthetic-root", llmConfig: config };
  const first = await sendAgentChat({ ...shared, messages: [request] });
  assert.equal(first.actions?.[0]?.type, "a2ui");
  const input = { ...submitted, a2ui: { ...submission, replyId: first.id } };
  const second = await sendAgentChat({ ...shared, messages: [request, first, input] });
  assert.equal(second.meta?.taskId, first.meta?.taskId);
  assert.match(prompts[1]!, /synthetic-sensitive-value/);
  assert.match(JSON.stringify(second.actions), /synthetic-sensitive-value/);
  const historical = [request, first, marker, second];
  const third = await sendAgentChat({ ...shared, messages: [...historical, { ...request, id: "u3", content: "next" }] });
  assert.equal(third.meta?.taskId, first.meta?.taskId);
  assert.doesNotMatch(prompts[2]!, /synthetic-sensitive-value/);
  assert.equal((await host.task()).turn, 3);
  assert.equal(host.requests.filter(request => request.path.endsWith("/answer")).length, 2);
});

test("local recovery accepts the original card and the public marker, never the submitted payload", async () => {
  const { RecoveryMessageSchema, CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
  const recovered = CompanionRecoverySchema.parse({ messages: [request, reply, marker], draft: "unsent",
    references: [], attachments: [], prompt: "", pending: false });
  assert.deepEqual(recovered.messages[1]?.actions, [card]);
  assert.equal(recovered.draft, "unsent");
  assert.equal(RecoveryMessageSchema.safeParse(submitted).success, false);
  assert.ok(!JSON.stringify(recovered).includes("synthetic-sensitive-value"));
});

test("recovery preserves a live form on parent edits and never journals the private Host data model", async () => {
  activatePrincipal(owner);
  const { CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
  const { useWorkspaceRecovery } = await import("../src/lib/use-workspace-recovery");
  const { capturePrivateStorage } = await import("../src/lib/identity");
  const { default: AgentA2ui } = await import("../src/components/agent-workspace/AgentA2ui");
  const initialCard = { ...card, messages: [
    card.messages[0]!,
    { version: "1.0", updateComponents: { surfaceId: "form", components: [
      { id: "root", component: "TextField", label: "Name", value: { "@path": "/name" } },
    ] } },
  ] };
  const form = { ...reply, actions: [initialCard] };
  const merged = { ...followUp, actions: [{ ...initialCard, messages: [
    ...initialCard.messages, { version: "1.0", updateDataModel: { surfaceId: "form", path: "/", value: submission.a2uiRendererDataModel!.surfaces.form } },
  ] }] };
  let state: ReturnType<typeof useWorkspaceRecovery<ReturnType<typeof CompanionRecoverySchema.parse>>>;
  const initial = () => ({ messages: [request, form], draft: "", references: [], attachments: [], prompt: "", threads: [], pending: false });
  function Probe() {
    state = useWorkspaceRecovery("companion:a2ui-probe", CompanionRecoverySchema, initial);
    return React.createElement(AgentA2ui, {
      messages: state.value.messages[1]!.actions![0]!.messages!, replyId: reply.id, actionIndex: 0,
      active: true, t: (zh: string) => zh, submit: async () => false,
    });
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const tick = async () => { await new Promise(resolve => setTimeout(resolve, 20)); };
  try {
    await React.act(async () => root.render(React.createElement(Probe)));
    await tick();
    const surface = container.querySelector("[data-surface]");
    assert.ok(surface, container.textContent ?? "");
    const input = (surface.querySelector("input,textarea") ?? surface.firstElementChild?.shadowRoot?.querySelector("input,textarea")) as HTMLInputElement | undefined;
    assert.ok(input, surface.firstElementChild?.shadowRoot?.innerHTML ?? surface.innerHTML);
    input.value = "unsent form value";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await React.act(async () => state.field("draft", "other composer text"));
    await tick();
    assert.equal(container.querySelector("[data-surface]"), surface);
    assert.equal(input.value, "unsent form value");
    const history = [{ ...request, content: "A2UI" }, form, { ...marker, submittedA2ui: true as const }, merged];
    await React.act(async () => state.set(value => ({ ...value, messages: history, threads: [
      { id: "thread-one", title: "saved", scopeTag: "companion", updatedAt: now, messages: history, inputMessage: "", pendingAttachments: [], pendingReferences: [] },
    ] })));
    assert.match(JSON.stringify(state!.value.messages), /synthetic-sensitive-value/);
    const raw = capturePrivateStorage().getItem("betterme.recovery.v1:companion:a2ui-probe")!;
    assert.ok(raw);
    assert.doesNotMatch(raw, /synthetic-sensitive-value|unsent form value/);
    const saved = CompanionRecoverySchema.parse(JSON.parse(raw).value);
    assert.equal(saved.draft, "other composer text");
    assert.deepEqual(saved.messages.map(m => m.id), history.map(m => m.id));
    assert.deepEqual(saved.threads[0]?.messages.map(m => m.id), history.map(m => m.id));
    assert.deepEqual(saved.messages[1]?.actions, [initialCard]);
    assert.deepEqual(saved.messages[3]?.actions, [{ type: "a2ui" }]);
    assert.deepEqual(saved.threads[0]?.messages[3]?.actions, [{ type: "a2ui" }]);
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
  }
});

test("explicit sync rehydrates a legacy actions:[] entry only for the current waiting reply", async () => {
  const { mergeFreeChatTaskMessages, mapFreeChatTaskMessages } = await import("../src/components/agent-workspace/companion-helpers");
  const { chatMessagesForRequest } = await import("../src/services/agent-client");
  const firstResult = { ...followUp, actions: [card] };
  const lastMarker = { ...submitted, id: "u3", a2ui: { ...submission, replyId: firstResult.id } };
  const latest = { ...reply, id: "a3" };
  const local = [request, reply, marker, followUp, { ...marker, id: "u3" }, { ...latest, actions: [] }];
  const canonical = { ...task, turn: 3, reply: latest, conversation: {
    messages: [request, reply, submitted, firstResult, lastMarker, latest],
  } };
  assert.deepEqual(mapFreeChatTaskMessages(canonical).at(-1)?.actions, [{ type: "a2ui" }], "a background projection is not an explicit sync");
  const synced = mergeFreeChatTaskMessages(canonical, local);
  assert.deepEqual(synced.at(-1)?.actions, [card]);
  assert.deepEqual(synced[3]?.actions, [{ type: "a2ui" }]);
  assert.equal(synced.at(-2)?.submittedA2ui, true);
  assert.equal(synced[2]?.submittedA2ui, true);
  assert.ok(synced.every(item => !item.a2ui));
  assert.doesNotMatch(JSON.stringify(synced), /synthetic-sensitive-value/);
  const outgoing = chatMessagesForRequest(synced);
  assert.deepEqual(outgoing[3]?.actions, []);
  assert.ok(outgoing.every(item => !item.submittedA2ui));
  const paused = mergeFreeChatTaskMessages({ ...canonical, status: "paused" }, synced);
  assert.deepEqual(paused.at(-1)?.actions, [{ type: "a2ui" }]);
  const { client, writes } = transport([canonical]);
  const next = { ...submitted, id: "u4", a2ui: { ...submission, replyId: latest.id } };
  await client.send({ ...args, messages: [...outgoing, next] });
  assert.deepEqual(writes.map(entry => entry.body.message), [next]);
});

test("redacted forms offer one manual restore only on the active reply and never submit automatically", async () => {
  const { AgentReplyActionsCard } = await import("../src/components/agent-workspace/AgentReplyActionsCard");
  const container = document.createElement("div");
  const root = createRoot(container);
  const reads: string[][] = [], sends: unknown[] = [];
  const render = async (active: boolean, busy = false) => React.act(async () => root.render(React.createElement(AgentReplyActionsCard, {
    actions: [{ type: "a2ui" }, { type: "a2ui" }], msgId: followUp.id, taskId, t: zh => zh, isDark: false,
    copiedId: null, onCopy: () => {}, resumeProposalStates: {}, onDecideResumeProposal: () => {},
    clarificationActive: active, chatBusy: busy, onRestoreA2ui: (...args) => { reads.push(args); },
    onSubmitA2ui: async value => { sends.push(value); return true; },
  })));
  try {
    await render(false);
    assert.equal(container.querySelector("button"), null);
    await render(true, true);
    assert.equal(container.querySelector("button")?.disabled, true);
    await render(true);
    assert.equal(container.querySelectorAll("button").length, 1);
    assert.equal(reads.length, 0);
    container.querySelector("button")!.click();
    assert.deepEqual(reads, [[task.id, followUp.id]]);
    assert.deepEqual(sends, []);
  } finally {
    await React.act(async () => root.unmount());
  }
});
