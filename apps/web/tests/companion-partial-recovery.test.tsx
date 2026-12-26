/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import {registerHooks} from "node:module";
import {Window} from "happy-dom";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"https://account-conversation-race.invalid"});
for(const key of ["window","document","navigator","localStorage","sessionStorage","HTMLElement","HTMLTextAreaElement","HTMLButtonElement","HTMLInputElement","Element","Node","Event","CustomEvent","KeyboardEvent","MouseEvent","MutationObserver","requestAnimationFrame","cancelAnimationFrame","getComputedStyle"] as const)Object.defineProperty(globalThis,key,{value:(dom as unknown as Record<string,unknown>)[key],configurable:true,writable:true});
Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const React=await import("react");Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal}=await import("../src/lib/identity");
import type { TestContext } from "node:test";
import type { AgentChatRequest, ChatMessage } from "../src/services/agent-client";
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { AgentSidebarProvider, useAgentSidebar } = await import("../src/components/AgentSidebar");
const { CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
const { FreeChatTaskError, defaultFreeChatTaskClient } = await import("../src/services/free-chat-task-client");
const { AgentCompanion } = await import("../src/components/AgentCompanion");
const owner = { id: "11111111-1111-4111-8111-111111111111", username: "fixture", displayName: "Fixture" };
const taskId = "ct_" + "3".repeat(32);
const meta = { taskId, source: "agent-host" as const, status: "ready" as const, provider: "ollama" as const,
  providerLabel: "Ollama", model: "fixture", observedAt: "2026-12-26T01:30:00.000Z" };
const user: ChatMessage = { id: "original", role: "user", hostTaskId: taskId,
  content: "请给出可调参数的开放式演示。", uiMode: "auto", adaptiveUi: true };
const partial: ChatMessage = { id: "partial", role: "assistant", meta: { ...meta, completeness: "partial" },
  content: "本轮交互界面未通过校验，未交付可操作组件。已停止自动重试。", documentFailure: { kind: "partial", rejected: [0] } };
const generated = "请仅补齐上一条回复中未通过校验的第 1 个交互组件，保留已通过的内容，不要重复已完成的正文，并且不要再次执行任何外部工具或业务操作。如果无法生成可校验的组件，请直接说明限制。";
const repair: ChatMessage = { ...user, id: "repair-1", content: generated };
const repeated: ChatMessage = { ...repair, id: "repair-2" };
const question: ChatMessage = { id: "clarification", role: "assistant", content: "还需要一项信息", meta,
  actions: [{ type: "clarification_bundle", title: "还需要一项信息", questions: [{ id: "q", prompt: "请提供上一条回复的完整内容。",
    options: [], selection: "single", allowFreeText: true, canSkip: true }] }] };

function Show() {
  const show = useAgentSidebar()?.show;
  React.useEffect(() => show?.("conversation", "companion"), [show]);
  return null;
}
async function flush(action?: () => void) {
  await React.act(async () => { action?.(); await new Promise(resolve => setTimeout(resolve, 20)); });
}
async function setup(t: TestContext, messages: ChatMessage[], draft = "", send?: (request: AgentChatRequest) => Promise<ChatMessage>, principal = owner) {
  const scope = "partial-repair-fixture";
  const key = "betterme.owner.v1:" + principal.id + ":betterme.recovery.v1:companion:" + scope;
  const state = CompanionRecoverySchema.parse({ messages, draft, references: [], attachments: [], prompt: "", pending: false,
    activeThreadId: "main", threads: [] });
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const calls: AgentChatRequest[] = [];
  t.mock.method(defaultFreeChatTaskClient, "reattach", async () => undefined);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => String(input).endsWith("/routing")
    ? Response.json({ policy: {revision:0,mode:"legacy",preferred:"fixture",backups:[],allowApiBackups:false} }) : Response.json({ runtimes: [] }));
  activatePrincipal(principal);
  dom.localStorage.setItem(key, JSON.stringify({ version: 1, value: state }));
  t.after(async () => {
    await flush(() => root.unmount());
    node.remove();
    activatePrincipal(undefined);
    dom.localStorage.clear();
  });
  await flush(() => root.render(<UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
    <AgentSidebarProvider>
      <Show/>
      <AgentCompanion workspaceKey={scope} llmConfig={{ provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", apiKey: "", model: "fixture", temperature: 0 }}
        resume={null} onOpenWorkspace={() => {}} onOpenAiConfig={() => {}}
        sendChat={async request => {
          calls.push(request);
          return send ? send(request) : { id: "ok", role: "assistant", meta, content: "收到。" };
        }}/>
    </AgentSidebarProvider>
  </UiPreferencesProvider>));
  await flush();
  const composer = () => node.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
  const rows = () => [...node.querySelectorAll(".agent-companion-chat-message.is-user")].map(row => row.textContent);
  const answer = async (text: string) => {
    const input = node.querySelector<HTMLInputElement>("input.clarify-input")!;
    assert.ok(input, node.textContent?.slice(-450));
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => node.querySelector<HTMLButtonElement>(".clarify-submit")!.click());
    await flush();
  };
  const journal = () => CompanionRecoverySchema.parse(JSON.parse(dom.localStorage.getItem(key)!).value);
  return { calls, composer, rows, answer, node, journal };
}

test("a failed partial repair includes its own source, not unrelated turns, and leaves the composer alone", async t => {
  const s = await setup(t, [{ ...user, id: "earlier", content: "Private earlier" }, user, partial], "", async () => {
    throw new FreeChatTaskError("Rejected", "invalid_plain_chat_reply", taskId);
  });
  const btn = s.node.querySelector<HTMLButtonElement>(".agent-reply-partial-actions button")!;
  assert.ok(btn);
  await flush(() => { btn.click(); btn.click(); });
  assert.equal(s.calls.length, 1);
  assert.equal(s.composer().value, "");
  const prompt = s.calls[0]!.messages.at(-1)!.content;
  assert.equal(prompt, (await import("@better-me/agent-contracts")).buildAdaptiveRepairPrompt("1", user.content));
  assert.doesNotMatch(prompt, /Private earlier/);
});

test("a restored clarification sends the card response only and preserves the independent composer", async t => {
  const s = await setup(t, [user, partial, repair, repeated, question], "separate unsent draft");
  await s.answer("什么意思");
  assert.equal(s.calls.length, 1);
  const request = s.calls[0]!;
  assert.equal(request.clarificationReplyTo, question.id);
  const message = request.messages.at(-1)!;
  assert.match(message.content, /什么意思/);
  assert.doesNotMatch(message.content, /separate unsent draft|请仅补齐/);
  assert.equal(message.role, "user");
  assert.deepEqual(Object.keys(message).sort(), ["adaptiveUi", "content", "createdAt", "id", "role", "uiMode"]);
  assert.deepEqual(request.messages.slice(0, -1).map(entry => entry.id), ["original", "partial", "repair-1", "repair-2", "clarification"]);
  assert.equal(s.composer().value, "separate unsent draft");
  assert.equal(s.rows().filter(text => text?.includes(generated)).length, 1);
  assert.match(s.rows().join(""), /2 次补齐记录/);
  assert.equal(s.node.querySelector(".agent-repair-new-draft"), null);
});

test("a recovered short-answer form uses AG-UI once with the real companion request and a local isolated Host", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createAgentServer } = await import("../../agent-host/src/server");
  const { MemorySaver } = await import("../../agent-host/tests/fixtures/checkpointer");
  const { registerTestIdentity } = await import("../../agent-host/tests/fixtures/identity");
  const { createFreeChatTaskClient } = await import("../src/services/free-chat-task-client");
  const { mapFreeChatTaskMessages } = await import("../src/components/agent-workspace/companion-helpers");
  const directory = await mkdtemp(join(tmpdir(), "bm-clarification-ui-"));
  const authToken = "synthetic-ui-fixture";
  const prompts: string[] = [];
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, authToken, allowedOrigins: [], runtimeDefinitions: [],
    identityDirectory: join(directory, "identity"), runsDirectory: join(directory, "runs"),
    understandingDirectory: join(directory, "understanding"), checkpointer: new MemorySaver() as never,
    careerTaskReasoner: async () => async prompt => {
      prompts.push(prompt);
      return prompts.length === 1
        ? JSON.stringify({ kind: "reply", content: question.content, actions: question.actions })
        : JSON.stringify({ kind: "reply", content: "已收到你的问题。" });
    },
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const identity = await registerTestIdentity(baseUrl, authToken, "synthetic-repair");
  const realFetch = globalThis.fetch;
  const requests: { path: string; status: number }[] = [];
  const wireKeys: string[][] = [];
  const client = createFreeChatTaskClient({ baseUrl, pollMs: 5, fetch: async (url, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(identity.headers)) headers.set(key, value);
    headers.set("Authorization", "Bearer " + authToken);
    if (init?.method === "POST" && String(url).endsWith("/ag-ui")) {
      const message = JSON.parse(String(init.body)).resume[0].payload.message;
      wireKeys.push(Object.keys(message).sort());
      // Enforce the earlier strict Host shape even when running the latest server.
      if ("adaptiveUi" in message) return Response.json({ error: "invalid_task_request" }, { status: 400 });
    }
    const response = await realFetch(url, { ...init, headers });
    if (init?.method === "POST") requests.push({ path: new URL(String(url)).pathname, status: response.status });
    return response;
  } });
  activatePrincipal(identity.principal);
  const workspaceKey = "companion:partial-repair-fixture:main";
  const rootScopeKey = "partial-repair-fixture:session:main";
  const runtime = { kind: "model", modelSettings: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", model: "fixture", temperature: 0 } } as const;
  const response = await client.send({ workspaceKey, rootScopeKey, runtime, messages: [{ id: "request", role: "user", content: generated }] });
  const savedTask = await client.get(response.meta!.taskId!);
  let finished = false;
  let error: unknown;
  const s = await setup(t, mapFreeChatTaskMessages(savedTask, true), "independent", async request => {
    try {
      assert.ok(request.workspaceKey && request.runtime);
      const answer = await client.send({ ...request, workspaceKey: request.workspaceKey, runtime: request.runtime });
      const saved = await client.get(savedTask.id);
      const reply = mapFreeChatTaskMessages(saved, true).at(-1)!;
      assert.equal(reply.id, answer.id);
      return reply;
    } catch (failure) {
      error = failure;
      throw failure;
    } finally { finished = true; }
  }, identity.principal);
  await s.answer("什么意思");
  for (let i = 0; i < 90 && !finished; i++) await flush();
  assert.ok(finished);
  assert.deepEqual(wireKeys, [["content", "createdAt", "id", "role", "uiMode"]]);
  assert.ifError(error);
  assert.equal(s.composer().value, "independent");
  assert.equal(requests.filter(item => item.path.endsWith("/ag-ui")).length, 1);
  assert.equal(requests.at(-1)?.status, 200);
  assert.match(prompts.at(-1)!, /什么意思/);
  await React.act(async () => {
    const prior = await client.get(savedTask.id);
    const followup = { id: "next", role: "user", content: "换一种方式讲解", uiMode: "auto", adaptiveUi: true } as const;
    await client.send({ workspaceKey, rootScopeKey, runtime, messages: [...mapFreeChatTaskMessages(prior, true), followup] });
    const final = await client.get(savedTask.id);
    assert.equal(final.conversation.messages.find(item => item.id === followup.id)?.adaptiveUi, true);
    assert.equal(requests.filter(item => item.path.endsWith("/answer")).length, 1);
  });
});

test("a failed answer retains the short reply, never copies it to the composer and needs a fresh explicit submit", async t => {
  let count = 0;
  const s = await setup(t, [user, partial, repair, repeated, question], generated, async () => {
    if (++count === 1) throw new FreeChatTaskError("Rejected", "invalid_task_request", taskId);
    return { id: "accepted", role: "assistant", meta, content: "收到。" };
  });
  await s.answer("什么意思");
  assert.equal(count, 1);
  assert.equal(s.node.querySelector<HTMLInputElement>("input.clarify-input")?.value, "什么意思");
  assert.equal(s.composer().value, generated);
  assert.equal(s.rows().length, 2);
  await flush(() => s.node.querySelector<HTMLButtonElement>(".clarify-submit")!.click());
  assert.equal(count, 2);
  assert.equal(s.calls[1]!.clarificationReplyTo, question.id);
  assert.equal(s.calls[1]!.messages.filter(item => item.content.includes("什么意思")).length, 1);
  assert.equal(s.composer().value, "");
});

test("a restored repeated repair can start a clean draft with the original request, archiving the old draft without dispatch", async t => {
  const original = { ...user, content: "  示例一\n请保留原始标点和换行。  " };
  const history = [original, partial, repair, repeated, question];
  const s = await setup(t, history, "独立草稿");
  const button = s.node.querySelector<HTMLButtonElement>(".agent-repair-new-draft");
  assert.ok(button);
  assert.match(button.textContent!, /用原问题新建草稿/);
  await flush(() => { button.click(); button.click(); });
  assert.equal(s.calls.length, 0);
  assert.equal(s.composer().value, original.content);
  const state = s.journal();
  assert.equal(state.threads.length, 1);
  assert.equal(state.threads[0]!.inputMessage, "独立草稿");
  assert.deepEqual(state.threads[0]!.messages.map(m => m.id), history.map(m => m.id));
  assert.equal(state.messages.length, 0);
  assert.equal(state.draft, original.content);
  assert.deepEqual(state.attachments, []);
  assert.deepEqual(state.references, []);
  assert.equal(s.node.querySelector(".agent-repair-new-draft"), null);
});

test("an unrelated task in the same account never offers a previous task's draft, even with repeated user text", async t => {
  const other = "ct_" + "1".repeat(32);
  const s = await setup(t, [user, partial, repair, repeated, { ...question, meta: { ...meta, taskId: other } }], "不要覆盖");
  assert.equal(s.node.querySelector(".agent-repair-new-draft"), null);
  assert.equal(s.composer().value, "不要覆盖");
  assert.equal(s.calls.length, 0);
});

test("the repair controls do not repeat a submitted form, private source, repair or unrelated user request", async () => {
  const { partialRepairPrompt, repairDisplayCounts } = await import("../src/lib/partial-reply-repair");
  const { buildAdaptiveRepairPrompt, TEXT_REVIEW_MARKER } = await import("@better-me/agent-contracts");
  const other = "ct_" + "4".repeat(32);
  const previous = { ...user, content: "A\nB" };
  const next = { ...repair, content: buildAdaptiveRepairPrompt("1", previous.content) };
  for (const input of [repair, next, { ...previous, hostTaskId: other }, { ...previous, submittedA2ui: true as const },
    { ...previous, content: "以下是我的澄清回答：\n用户输入" }, { ...previous, content: "Review " + TEXT_REVIEW_MARKER + "private" },
    { ...previous, content: "请更新\n\n[UI feedback]\n{}" }, { ...previous, content: "请更新\n\n[Goal feedback]\n{}" },
    { ...previous, attachments: [{ name: "private", mimeType: "image/png", dataUrl: "private" }] }]) {
    assert.equal(partialRepairPrompt(partial, input), undefined);
  }
  const more = { ...next, id: "repeat" };
  assert.deepEqual([...repairDisplayCounts([previous, partial, next, more])], [[2, 0], [3, 2]]);
  assert.equal(repairDisplayCounts([previous, partial, next, { ...more, hostTaskId: other }]).size, 0);
  assert.equal(repairDisplayCounts([previous, partial, previous, { ...previous, id: "ordinary" }]).size, 0);
  assert.equal(repairDisplayCounts([previous, partial, next, { ...more, content: more.content + "edited" }]).size, 0);
});

for (const kind of ["clarification", "repair"] as const) {
  test(kind + " errors cannot dispatch a separate private draft via a global retry", async t => {
    let attempts = 0;
    const isForm = kind === "clarification";
    const s = await setup(t, isForm ? [user, partial, repair, repeated, question] : [user, partial], "private unrelated draft", async () => {
      if (++attempts === 1) throw new FreeChatTaskError("Busy", "model_provider_503", taskId);
      return { id: "ready", role: "assistant", meta, content: "收到。" };
    });
    const retry = () => s.node.querySelector<HTMLButtonElement>(isForm ? ".clarify-submit" : ".agent-reply-partial-actions button")!;
    if (isForm) await s.answer("什么意思");
    else await flush(() => retry().click());
    assert.equal(s.calls.length, 1);
    assert.ok(![...s.node.querySelectorAll("[data-task-guidance] button")].some(button => button.textContent?.includes("再试一次")));
    assert.equal(s.composer().value, "private unrelated draft");
    assert.ok(retry());
    await flush(() => retry().click());
    assert.equal(s.calls.length, 2);
    for (const request of s.calls) {
      assert.equal(request.clarificationReplyTo, isForm ? question.id : undefined);
      assert.doesNotMatch(request.messages.at(-1)!.content, /private unrelated draft/);
    }
  });
}
