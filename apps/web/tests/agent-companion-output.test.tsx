import {widgetChat} from "./fixtures/widget-chat";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import { projectResume, type LlmConfig } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import { ChatMessageSchema, type ConversationActivityData, type ConversationRunTrace, type FreeChatTask, type LocalChatBudgetReceipt } from "@better-me/agent-contracts";
import type { ChatMessage } from "../src/services/agent-client";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://agent-companion-output-fixture.invalid" });
// Keep real FileReader decoding, but gate its start so image assertions cannot
// accidentally depend on setImmediate winning a race with platform timers.
const pendingImageReads: Array<() => Promise<void>> = [];
class DeferredFileReader extends dom.FileReader {
  override readAsDataURL(blob: Parameters<InstanceType<typeof dom.FileReader>["readAsDataURL"]>[0]) {
    pendingImageReads.push(() => new Promise<void>((resolve) => {
      this.addEventListener("loadend", () => resolve(), { once: true });
      super.readAsDataURL(blob);
    }));
  }
}
let reduceMotionPreference = false;
Object.defineProperty(dom, "matchMedia", {
  configurable: true,
  value: () => ({ get matches() { return reduceMotionPreference; }, addEventListener() {}, removeEventListener() {} }),
});
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  FileReader: DeferredFileReader,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { AgentCompanion } = await import("../src/components/AgentCompanion.tsx");
const { defaultFreeChatTaskClient, FreeChatTaskError } = await import("../src/services/free-chat-task-client.ts");
const originalFetch = globalThis.fetch;


async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await nextTurn();
    await nextTurn();
  });
}

async function flushImageRead(action: () => void) {
  await flush(action);
  await act(async () => {
    while (pendingImageReads.length) await pendingImageReads.shift()!();
  });
}
test.afterEach(() => dom.localStorage.clear());

test("the trace distinguishes the catalog offer, model choice, and actual response cards", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CompanionRunTrace } = await import("../src/components/agent-workspace/CompanionRunTrace");
  const at = "2026-12-10T08:00:01.000Z";
  function render(steps: ConversationActivityData[], actions?: ChatMessage["actions"]) {
    const activity = steps.map((step, index) => ({ ...step, sequence: index + 1, at }));
    const message: ChatMessage = {
      id: "reply", role: "assistant", content: "请选择你的目标", actions,
      meta: { provider: "ollama", providerLabel: "Ollama", model: "fixture", source: "agent-host", status: "ready", observedAt: at,
        runTrace: { startedAt: at, replyAt: at, modelCalls: steps.filter(step => step.stage === "generating").length, activity } },
    };
    return renderToStaticMarkup(h(CompanionRunTrace, { message, t: zh => zh, readTrace: async () => undefined }));
  }
  const offered = { stage: "generating", skillCatalog: "offered" } as const;
  const selected = render([offered, { stage: "skills", skills: ["ag-ui"] }, { stage: "generating", skillCatalog: "using_loaded" }]);
  assert.match(selected, /已提供技能目录.*模型选择并加载.*ag-ui.*纯文字回复/s);
  assert.doesNotMatch(selected, /模型选择直接回答|可选问题/);
  const directCard = render([offered], [{ type: "clarification_bundle", questions: [
    { id: "q1", prompt: "目标岗位", selection: "single", allowFreeText: true, canSkip: true,
      options: [{ id: "a", label: "后端" }, { id: "b", label: "全栈" }] },
  ] }]);
  assert.match(directCard, /模型选择直接回答.*可选问题 1 个/s);
  const retried = render([offered, { stage: "retry" }, { stage: "generating", skillCatalog: "model_budget" }]);
  assert.match(retried, /已提供技能目录.*本轮调用预算保留给当前回复/s);
  assert.doesNotMatch(retried, /模型选择直接回答/);
  assert.match(render([{ stage: "generating", skillCatalog: "context_budget" }]), /上下文余量不足/);
  assert.doesNotMatch(render([{ stage: "generating" }]), /技能目录|模型选择|纯文字回复/);
  const draft = { stage: "generating", delivery: "draft", expectedItems: 5, criteriaCount: 2 } as const;
  const review = { stage: "generating", delivery: "review", criteriaCount: 2 } as const;
  const delivery = render([offered, draft, review]);
  assert.match(delivery, /按需求生成正文.*目标 5 项.*验收条件 2 条.*对照用户要求复核.*验收条件 2 条/s);
  assert.doesNotMatch(delivery, /模型选择直接回答/);
  const planning = { ...offered, delivery: "plan" } as const;
  const waiting = render([planning, { stage: "validating", assessment: "needs_input" }]);
  assert.match(waiting, /已提供技能目录.*等待补充材料或回答/s);
  assert.doesNotMatch(waiting, /回复就绪|模型选择直接回答/);
  const repaired = render([planning, draft, review, { stage: "retry", assessment: "replan" },
    planning, draft, review, { stage: "validating", assessment: "verified", criteriaCount: 2 }]);
  assert.match(repaired, /重新选择下一步.*已核对 2 条要求的正文引文/s);
  assert.doesNotMatch(render([offered, { stage: "skills", skills: ["grill-me"] },
    { stage: "generating", skillCatalog: "using_loaded" }, draft, review]), /模型选择直接回答/);
  assert.doesNotMatch(render([review]), /目标 \d+ 项|模型选择直接回答/);
});

test("the saved trace distinguishes the local window decision from last-call timing and preserves absent measurements", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { CompanionRunTrace } = await import("../src/components/agent-workspace/CompanionRunTrace");
  const at = "2026-12-11T08:49:23.000Z";
  function render(runtime?: LocalChatBudgetReceipt["runtime"], localTiming?: ConversationRunTrace["localTiming"], english = false) {
    const message: ChatMessage = {
      id: "local-trace", role: "assistant", content: "合成复盘",
      meta: { provider: "ollama", providerLabel: "Ollama", model: "fixture", source: "agent-host", status: "ready", observedAt: at,
        runTrace: { startedAt: at, replyAt: at, modelCalls: 4, localTiming,
          contextBudget: { windowTokens: 4096, inputLimit: 3072, estimatedInputTokens: 2210, replyTokens: 768,
            foldedReplies: 0, fits: true, runtime, reading: { page: 3, pages: 3, covered: 38, total: 38 } } } },
    };
    const container = dom.document.createElement("section");
    container.innerHTML = renderToStaticMarkup(h(CompanionRunTrace, {
      message, historical: true, t: (zh, en) => english ? en : zh, readTrace: async () => undefined,
    }));
    return container.textContent ?? "";
  }
  const detailed = render({ source: "loaded", backend: "llamacpp", pressure: "warning", recommended: 8192 },
    { queuedMs: 0, loadMs: 1300, prefillMs: 336, decodeMs: 5231, cachedTokens: 1430 });
  assert.match(detailed, /历史回复执行记录.*运行窗口 4,096 tokens · 已加载模型.*llama\.cpp.*内存压力偏高.*建议窗口 8,192 tokens/s);
  assert.match(detailed, /第 3\/3 批预计输入.*最后一次调用实耗.*缓存命中 1,430 tokens.*排队 0 ms.*加载 1\.3 s.*预填充 336 ms.*生成 5\.2 s/s);
  const adaptive = render({ source: "adaptive", backend: "mlx", pressure: "normal", recommended: 4096 }, { queuedMs: 15 }, true);
  assert.match(adaptive, /Adaptive.*MLX.*Normal memory pressure.*Latest call usage.*Queued 15 ms/s);
  assert.doesNotMatch(adaptive, /Recommended window|Prefill|Decode|Cached/);
  const fallback = render({ source: "fallback", pressure: "critical", recommended: 4096 });
  assert.match(fallback, /保守默认值.*内存压力过高/s);
  assert.doesNotMatch(fallback, /排队|缓存命中|其他后端/);
  assert.doesNotMatch(render(), /已加载模型|保守默认值|自动调节|内存压力|缓存命中|排队/);
});

test("sending the same draft retries a truncated local-model turn inside the same conversation",
  t => exerciseSavedTurn(t, "model_output_incomplete"));
test("a rejected delivery offers explicit retry of the original request in the same task",
  t => exerciseSavedTurn(t, "decision_repair_exhausted"));

async function exerciseSavedTurn(t: TestContext, failure: "model_output_incomplete" | "decision_repair_exhausted") {
  const truncated = failure === "model_output_incomplete";
  const scope = "synthetic-truncated-companion";
  const taskId = "ct_" + "a".repeat(32);
  const user = { id: "synthetic-incomplete-user", role: "user" as const, content: "请给出两项行动。" };
  const tool = { toolCallId: "synthetic-tool", name: "查询工具", title: "查询工具", kind: "search" as const,
    startedAt: "2026-12-10T08:00:01.000Z", status: "failed" as const };
  const reply = { id: "synthetic-incomplete-reply", role: "assistant" as const, content: "先列出两项行动。",
    meta: { provider: "ollama" as const, model: "fixture", source: "agent-host" as const, status: "ready" as const,
      executionSummary: { toolCalls: [tool], toolCount: 1 },
      runTrace: { startedAt: "2026-12-10T08:00:22.000Z", modelAt: "2026-12-10T08:00:22.000Z", replyAt: "2026-12-10T08:00:25.400Z",
        modelCalls: 2, inputTokens: 486, outputTokens: 131, activity: [
          { stage: "accepted", sequence: 1, at: "2026-12-10T08:00:00.000Z" },
          { stage: "generating", sequence: 2, at: "2026-12-10T08:00:00.000Z" },
          { stage: "stopped", reason: "incomplete", sequence: 3, at: "2026-12-10T08:00:18.000Z" },
          { stage: "resumed", sequence: 4, at: "2026-12-10T08:00:22.000Z" },
          { stage: "generating", sequence: 5, at: "2026-12-10T08:00:22.000Z" },
          { stage: "validating", sequence: 6, at: "2026-12-10T08:00:25.300Z" },
        ] } } } satisfies NonNullable<FreeChatTask["reply"]>;
  const saved: FreeChatTask = {
    id: taskId, kind: "free_chat", ownerId: "synthetic-owner", workspaceKey: "companion:" + scope,
    rootScopeKey: scope, rootTaskId: taskId, objective: "合成自由对话", status: truncated ? "paused" : "failed", revision: 2,
    error: failure, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    sourceFingerprint: "synthetic-source", turn: 1, events: [], budget: { maxModelCalls: 4, maxActiveMs: 60000, maxToolCalls: 0 },
    usage: { modelCalls: 1, toolCalls: 0, activeMs: 10 }, runtimeBinding: { id: "synthetic", label: "合成模型", location: "local" },
    conversation: { messages: [user] }, partialOutput: truncated ? { text: "{", finishReason: "length" } : undefined,
  };
  t.mock.method(defaultFreeChatTaskClient, "get", async () => saved);
  const finish = Promise.withResolvers<void>();
  const resume = t.mock.method(defaultFreeChatTaskClient, "resume", async ({ task, rootScopeKey, onAgUiState, onExecutionEvent }: Parameters<typeof defaultFreeChatTaskClient.resume>[0]) => {
    assert.equal(task.id, taskId);
    assert.equal(rootScopeKey, scope);
    onAgUiState?.({ taskId, revision: 3, status: "running", cursor: 4, usage: saved.usage, action: null, chatStage: "generating" });
    onExecutionEvent?.({ seq: 1, taskId, type: "tool_call", timestamp: tool.startedAt, toolCall: { ...tool, status: "in_progress" } });
    onExecutionEvent?.({ seq: 2, taskId, type: "tool_call_update", timestamp: tool.startedAt, toolCallId: tool.toolCallId, status: "failed" });
    await finish.promise;
    return { ...saved, error: undefined, status: "awaiting_answer", reply, conversation: { messages: [user, reply] } } satisfies FreeChatTask;
  });
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentCompanion, {
      workspaceKey: scope, llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", model: "fixture", apiKey: "", temperature: 0 },
      onOpenWorkspace() {}, onOpenAiConfig() {},
      sendChat: async () => { throw new FreeChatTaskError("本轮未完成", failure, taskId); },
    }))));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
    const context = dom.document.querySelector<HTMLDetailsElement>(".agent-companion-chat-compose-bar [data-testid='agent-companion-composer-context']");
    assert.ok(context, "context information is available inside the composer toolbar");
    assert.equal(context.open, false);
    assert.match(context.querySelector("summary")?.getAttribute("aria-label") ?? "", /查看本轮上下文预算/);
    assert.match(context.textContent ?? "", /预计输入.*输入上限3,072 tokens.*回复预留768 tokens/s);
    const blankEstimate = Number(context.querySelector("meter")?.getAttribute("value"));
    const input = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, user.content);
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    assert.ok(Number(context.querySelector("meter")?.getAttribute("value")) > blankEstimate);
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(input.value, user.content);
    assert.match(dom.document.body.textContent ?? "", truncated ? /本轮回复未生成完整/ : /仍未通过校验/);
    const retry = [...dom.document.querySelectorAll("button")].find(button =>
      button.textContent?.trim() === (truncated ? "原处重试简短答复" : "继续原对话"));
    assert.ok(retry);
    assert.doesNotMatch(dom.document.body.textContent ?? "", /开启新对话（保留草稿）/);
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, "先改一下问题");
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(resume.mock.callCount(), 0);
    assert.equal(input.value, "先改一下问题");
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(input, user.content);
      input.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => truncated ? dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click() : retry.click());
    assert.equal(resume.mock.callCount(), 1);
    assert.match(dom.document.querySelector(".agent-companion-live-run")?.textContent ?? "", /模型正在生成回复/);
    assert.match(dom.document.querySelector(".agent-companion-run-tools")?.textContent ?? "", /查询工具.*失败/);
    await flush(() => finish.resolve());
    assert.equal(input.value, "");
    assert.match(dom.document.body.textContent ?? "", /先列出两项行动/);
    const trace = dom.document.querySelector<HTMLDetailsElement>(".agent-companion-run-trace");
    assert.ok(trace);
    assert.equal(trace.open, false);
    assert.match(trace.querySelector("summary")?.textContent ?? "", /执行记录.*已恢复.*总耗时 25\.4 s/);
    assert.match(trace.textContent ?? "", /调用模型.*回复就绪.*最后一次调用.*输入 486 tokens.*输出 131 tokens/s);
    assert.match(trace.textContent ?? "", /查询工具.*失败/);
    assert.doesNotMatch(context.textContent ?? "", /486 tokens/);
    assert.equal(dom.document.querySelector(".agent-companion-live-run"), null);
  } finally {
    finish.resolve();
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
}

test("four provider replies expose local-only read/stop controls; hide, page exit and remount never replay or lose the draft", async () => {
  const spoken: Array<{text:string;voice?:{localService:boolean};onstart?:()=>void;onend?:()=>void}> = [];
  let cancels=0,calls=0;
  const engine={getVoices:()=>[{lang:"zh-CN",localService:true},{lang:"en-US",localService:true},{lang:"zh-CN",localService:false}],
    speak:(utterance:typeof spoken[number])=>{spoken.push(utterance);utterance.onstart?.();},cancel:()=>{cancels++;}};
  Object.defineProperty(dom,"speechSynthesis",{configurable:true,value:engine});
  Object.defineProperty(dom,"SpeechSynthesisUtterance",{configurable:true,value:class {constructor(readonly text:string){}}});
  const messages=["DeepSeek","Ollama","OpenAI","Google"].map((provider,index)=>({id:`speech-${provider}`,role:"assistant",content:`${provider} 合成回复。 Keep your draft.`,
    meta:{provider:index===1?"ollama":index===3?"gemini":"openai-compatible",providerLabel:provider,model:"synthetic",source:"agent-host",status:"ready",completeness:"complete",observedAt:"2026-11-13T00:00:00Z"}}));
  dom.localStorage.setItem("betterme.recovery.v1:companion:synthetic-speech-unit",JSON.stringify({version:1,value:{messages:[...messages,{id:"speech-error",role:"assistant",content:"⚠️ 错误，不应朗读"}],draft:"  原草稿😀  ",references:[],attachments:[],prompt:"",pending:false}}));
  globalThis.fetch=async()=>Response.json({runtimes:[]});
  dom.document.body.innerHTML='<main id="fixture"></main>';
  let root=createRoot(dom.document.getElementById("fixture")!);
  const render=()=>root.render(h(UiPreferencesProvider,null,h(AgentCompanion,{workspaceKey:"synthetic-speech-unit",llmConfig:{provider:"ollama",model:"fixture",baseUrl:"http://127.0.0.1:1/v1",apiKey:"",temperature:0},onOpenWorkspace(){},onOpenAiConfig(){},sendChat:async()=>{calls++;throw Error("must not send");}})));
  const click=(label:string,index=0)=>flush(()=>dom.document.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"]`)[index]!.click());
  try {
    await flush(render);await click("打开 Agent 伴侣");assert.equal(spoken.length,0);
    assert.equal(dom.document.querySelectorAll('[aria-label="本机朗读"]').length,4,"error assistant is not a model reply");
    for(let index=0;index<4;index++){
      await click("本机朗读",index);assert.equal(spoken.at(-1)?.voice?.localService,true);await click("停止朗读");
      const count:number=spoken.length;await flush(()=>spoken.at(-1)?.onend?.());assert.equal(spoken.length,count,"late end after stop cannot enqueue");
    }
    await click("本机朗读");const beforeHide=cancels;await click("关闭 Agent 伴侣");assert.equal(cancels,beforeHide+1);
    const beforeOpen=spoken.length;await click("打开 Agent 伴侣");assert.equal(spoken.length,beforeOpen);
    await click("本机朗读");const beforeExit=cancels;await flush(()=>dom.dispatchEvent(new dom.Event("pagehide")));assert.equal(cancels,beforeExit+1);
    await flush(()=>root.unmount());root=createRoot(dom.document.getElementById("fixture")!);const beforeRemount=spoken.length;
    await flush(render);await click("打开 Agent 伴侣");assert.equal(spoken.length,beforeRemount);
    assert.ok([...dom.document.querySelectorAll("textarea")].some(field=>field.value==="  原草稿😀  "));assert.equal(calls,0);
    engine.getVoices=()=>[];await click("本机朗读");assert.match(dom.document.body.textContent??"",/本机音色尚未就绪/);assert.equal(spoken.length,beforeRemount);
  } finally {
    await flush(()=>root.unmount());globalThis.fetch=originalFetch;
    Reflect.deleteProperty(dom,"speechSynthesis");Reflect.deleteProperty(dom,"SpeechSynthesisUtterance");
  }
});

test("companion restores all saved turns and the unfinished question after remount without sending", async () => {
  const llmConfig: LlmConfig = { provider: "ollama", baseUrl: "https://synthetic.invalid", apiKey: "", model: "fixture", temperature: 0 };
  const messages = Array.from({ length: 90 }, (_, index) => ({ id: `synthetic-${index}`, role: index % 2 ? "assistant" : "user", content: `保留的第${index}轮` }));
  dom.localStorage.setItem("betterme.recovery.v1:companion:synthetic-reopen", JSON.stringify({ version: 1,
    value: { messages, draft: "尚未发送的伴侣草稿", references: [], attachments: [], prompt: "", pending: true } }));
  let calls = 0; let received: string[] = [];
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const render = () => root.render(h(UiPreferencesProvider, null, h(AgentCompanion, {...{sendChat:widgetChat},
    workspaceKey: "synthetic-reopen", llmConfig, onOpenAiConfig() {}, onOpenWorkspace() {},
    sendChat: async ({ messages }) => { calls++; received = messages.map(message => message.content); return { id: "full-history-reply", role: "assistant", content: "完整历史已收到" }; },
  })));
  try {
    await flush(render);
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
    const thread = dom.document.querySelector('[data-testid="agent-companion-chat-thread"]')!;
    assert.equal(thread.querySelectorAll("article").length, 40);
    assert.doesNotMatch(thread.textContent ?? "", /保留的第0轮/);
    assert.match(thread.textContent ?? "", /保留的第89轮/);
    await flush(() => thread.querySelector<HTMLButtonElement>(".agent-companion-history-more")!.click());
    assert.equal(thread.querySelectorAll("article").length, 80);
    await flush(() => thread.querySelector<HTMLButtonElement>(".agent-companion-history-more")!.click());
    assert.match(thread.textContent ?? "", /保留的第0轮/);
    assert.equal(thread.querySelectorAll("article").length, 90);
    assert.match(dom.document.body.textContent ?? "", /上次观察已断开.*原任务可能仍在后台运行.*不要重复发送/);
    assert.ok([...dom.document.querySelectorAll("textarea")].some(field => field.value === "尚未发送的伴侣草稿"));
    assert.equal(calls, 0);
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(calls, 1);
    assert.equal(received.length, 91);
    assert.deepEqual(received.slice(0, 90), messages.map(message => message.content));
    assert.equal(received[90], "尚未发送的伴侣草稿");
  } finally { await flush(() => root.unmount()); globalThis.fetch = originalFetch; }
});

test("the single text task is secondary, explicitly authorized and has no independent runtime selector", async () => {
  let posts=0;
  globalThis.fetch=async(_input,init)=>{if(init?.method==="POST")posts++;return Response.json({runtimes:[{id:"codex",name:"Codex",status:"available",capabilities:["text"]}]});};
  dom.document.body.innerHTML='<main id="fixture"></main>';
  const root=createRoot(dom.document.getElementById("fixture")!);
  try{
    await flush(()=>root.render(h(UiPreferencesProvider,null,h(AgentCompanion,{sendChat:widgetChat,llmConfig:{provider:"ollama",baseUrl:"http://127.0.0.1:1/v1",model:"fixture",apiKey:"",temperature:0},onOpenWorkspace(){},onOpenAiConfig(){}}))));
    await flush(()=>dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
    const tools=dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-tools-toggle"]')!;
    assert.equal(tools.getAttribute("aria-expanded"),"false");await flush(()=>tools.click());
    const toggle=dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-quick-run-toggle"]')!,content=dom.document.getElementById("agent-companion-quick-run-content")!;
    assert.equal(toggle.getAttribute("aria-expanded"),"false");assert.equal(content.hidden,true);await flush(()=>toggle.click());assert.equal(content.hidden,false);
    assert.match(content.textContent??"",/共用底座和工作区总额度/);assert.match(content.textContent??"",/不自动附加对话、简历或文件/);
    assert.equal(dom.document.querySelector("button.agent-runtime-tile"),null,"capability discovery must not silently replace the shared runtime");
    const field=content.querySelector<HTMLTextAreaElement>("textarea")!;
    await flush(()=>{Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(field,"  完整任务提示😀  ");field.dispatchEvent(new dom.Event("input",{bubbles:true}));});
    assert.equal(field.value,"  完整任务提示😀  ");assert.equal(content.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,false);
    assert.ok([...content.querySelectorAll<HTMLButtonElement>("button")].find(item=>item.textContent?.includes("开始运行"))!.disabled);assert.equal(posts,0);
    // Full authoritative answer / copy / remount are exercised against actual
    // authenticated HTTP and production defaults in one-off-task-http.test.tsx.
  }finally{await flush(()=>root.unmount());globalThis.fetch=originalFetch;}
});

test("a resume quote opens the companion and is sent as an in-panel model chat", async () => {
  let chatBody: Record<string, unknown> | undefined;
  let resolveChatResponse: ((response: Response) => void) | undefined;
  let workspaceOpenCount = 0;
  let referenceConsumedCount = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) {
      return Response.json({ runtimes: [{ id: "codex", name: "Codex", status: "available", version: "fixture", capabilities: ["text"] }] });
    }
    if (url.endsWith("/ui-chat-fixture") && init?.method === "POST") {
      chatBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return await new Promise<Response>((resolve) => { resolveChatResponse = resolve; });
    }
    return Response.json({ success: true, message: "ready" });
  }) as typeof fetch;

  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = {
    provider: "openai-compatible",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "fixture-key",
    model: "fixture-model",
    temperature: 0.3,
  };
  const reference = { type: "resume_text" as const, sourceLabel: "工作经历 · 项目成果", text: "将接口 P99 延迟降低 60%。" };
  try {
    await flush(() => root.render(
      h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
        h(AgentCompanion, {...{sendChat:widgetChat},
          onOpenWorkspace: () => { workspaceOpenCount += 1; },
          llmConfig,
          onOpenAiConfig: () => {},
          initialReference: reference,
          onReferenceConsumed: () => { referenceConsumedCount += 1; },
        }),
      ),
    ));

    const dialog = dom.document.querySelector<HTMLElement>('[role="dialog"][aria-label="Agent 运行控制台"]');
    assert.ok(dialog, "receiving a resume quote should open the Agent Companion");
    assert.match(dialog.textContent ?? "", /工作经历 · 项目成果/);
    assert.equal(referenceConsumedCount, 1);
    assert.equal(workspaceOpenCount, 0, "the quote action should not route to the full Agent workspace");
    const toolsToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-tools-toggle"]');
    const toolsContent = dom.document.getElementById("agent-companion-tools-content");
    assert.ok(toolsToggle && toolsContent);
    assert.equal(toolsToggle.getAttribute("aria-expanded"), "false");
    assert.equal(toolsContent.hidden, true, "secondary local tools should start collapsed");
    await flush(() => toolsToggle.click());
    assert.equal(toolsContent.hidden, false, "local tools should expand on demand");
    await flush(() => toolsToggle.click());
    const providerToggle = dom.document.querySelector<HTMLButtonElement>('[aria-controls="agent-provider-details"]');
    const providerDetails = dom.document.getElementById("agent-provider-details");
    assert.ok(providerToggle && providerDetails);
    await flush(() => providerToggle.click());
    assert.equal(providerDetails.hidden, false, "connection actions should remain available in provider details");

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]');
    assert.ok(textarea, "the companion should provide a local chat composer for the quote");
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "这项成果如何说得更可信？");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    const sendButton = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.getAttribute("aria-label") === "发送消息");
    assert.ok(sendButton);
    await flush(() => sendButton.click());
    assert.ok(dom.document.querySelector('[role="status"].agent-companion-chat-loading'), "waiting for the model should be explicit and accessible");
    assert.ok(dom.document.querySelector('[aria-label="停止生成并编辑问题"]'), "the running chat must offer a stop action");
    assert.equal(dom.document.querySelector('[aria-label="发送消息"]'), null, "the composer should not submit duplicate messages while waiting");
    assert.ok(resolveChatResponse);
    resolveChatResponse(Response.json({ reply: { id: "reply_fixture", role: "assistant", content: "已在 Agent 伴侣中完成引用回复。这段较长的附加内容用于确认打字机动画有足够时间展示，并且用户可以随时跳过动画查看完整格式化回复。" } }));

    for (let attempt = 0; attempt < 10 && !dom.document.body.textContent?.includes("已在 Agent 伴侣中完成引用回复"); attempt += 1) {
      await flush();
    }
    const messages = chatBody?.messages as Array<Record<string, unknown>> | undefined;
    const userMessage = messages?.at(-1);
    assert.equal(userMessage?.content, "这项成果如何说得更可信？");
    assert.deepEqual(userMessage?.references, [reference]);
    const typewriter = dom.document.querySelector<HTMLElement>('[data-testid="agent-companion-typewriter"]');
    assert.ok(typewriter, "a new model reply should reveal progressively with a typewriter effect");
    const skipButton = typewriter.querySelector<HTMLButtonElement>("button");
    assert.ok(skipButton, "the user can skip the reply animation");
    await flush(() => skipButton.click());
    assert.equal(dom.document.querySelector('[data-testid="agent-companion-typewriter"]'), null);
    assert.match(dom.document.body.textContent ?? "", /已在 Agent 伴侣中完成引用回复/);

    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "再问一个问题");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.click());
    assert.ok(resolveChatResponse);
    reduceMotionPreference = true;
    resolveChatResponse(Response.json({ reply: {
      id: "reply_reduced_motion",
      role: "assistant",
      content: "## 直接完整显示\n\n这里是 **完整 Markdown**，不会逐字播放。",
    } }));
    for (let attempt = 0; attempt < 10 && !dom.document.body.textContent?.includes("直接完整显示"); attempt += 1) {
      await flush();
    }
    assert.equal(dom.document.querySelector('[data-testid="agent-companion-typewriter"]'), null, "reduced motion should bypass the typewriter");
    assert.equal(dom.document.querySelector(".agent-companion-chat-skip-typing"), null, "reduced motion should not offer a skip control for an animation that is not running");
    assert.ok(dom.document.querySelector(".agent-companion-chat-message.is-assistant .agent-markdown-content"), "the complete answer should render as Markdown when reduced motion is enabled");
    const emphasizedText = dom.document.querySelector<HTMLElement>(".agent-companion-chat-message.is-assistant .agent-markdown-content strong");
    assert.ok(emphasizedText, "Markdown bold should remain semantic emphasis");
    assert.match(emphasizedText.className, /font-semibold/);
    assert.doesNotMatch(emphasizedText.className, /border|inline-block|bg-/i, "inline bold terms should not become outlined badge chips");
    assert.match(dom.document.body.textContent ?? "", /完整 Markdown/);
    assert.equal(workspaceOpenCount, 0);
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("a stopped chat restores its prompt and quote, and guided prompts stay editable before sending", async () => {
  const requests: Array<{ body: { messages: Array<{ role: string; content: string }> }; signal?: AbortSignal }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    if (url.endsWith("/ui-chat-fixture")) {
      requests.push({ body: JSON.parse(String(init?.body)), signal: init?.signal ?? undefined });
      if (requests.length > 1) return Response.json({ reply: { id: "guided-answer", role: "assistant", content: "先确认目标岗位，再逐步拆解。" } });
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
    }
    return Response.json({ success: true });
  }) as typeof fetch;
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentCompanion, {...{sendChat:widgetChat},
      onOpenWorkspace: () => {}, onOpenAiConfig: () => {},
      llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "fixture", temperature: 0.3 },
      initialReference: { type: "resume_text", sourceLabel: "工作经历", text: "只读的简历引用" },
    }))));
    const composer = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "请分析这一段");
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.click());
    assert.equal(requests.length, 1);
    const stop = dom.document.querySelector<HTMLButtonElement>('[aria-label="停止生成并编辑问题"]');
    assert.ok(stop, "the running chat needs a stop action beside the composer");
    await flush(() => stop.click());
    assert.equal(requests[0]?.signal?.aborted, true);
    assert.equal(composer.value, "请分析这一段");
    assert.match(dom.document.querySelector(".agent-companion-chat-pending-reference")?.textContent ?? "", /只读的简历引用/);
    assert.equal(dom.document.querySelectorAll(".agent-companion-chat-message.is-user").length, 0, "a cancelled question is a draft, not a completed turn");
    assert.equal(dom.document.querySelectorAll(".agent-companion-chat-message.is-assistant").length, 0);
    const guide = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-guide-plan"]');
    assert.ok(guide, "guided conversation should offer an editable next step");
    await flush(() => guide.click());
    assert.match(composer.value, /规划/);
    assert.equal(requests.length, 1, "choosing a guide must not send a private request on its own");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.click());
    assert.equal(requests.length, 2);
    assert.equal(requests[1]?.body.messages.length, 1, "the stopped question must not be replayed as a prior chat turn");
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("Companion carries the original request into a clean authorized chat as an unsent draft", async () => {
  const originalRequest = "请根据当前简历整理三条面试自我介绍";
  const requests: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) {
      return Response.json({ runtimes: [{ id: "codex", name: "Codex", status: "available", version: "fixture", capabilities: ["text"] }] });
    }
    if (url.endsWith("/ui-chat-fixture") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      requests.push(body);
      return Response.json({ reply: { id: `reply_${requests.length}`, role: "assistant", content: requests.length === 1 ? "当前尚未获得简历授权。" : "收到。" } });
    }
    return Response.json({ success: true, message: "ready" });
  }) as typeof fetch;

  const document = createInitialDocument("2026-10-27T12:00:00.000Z");
  document.factBase.profile.displayName = { zh: "绝不可发送的姓名", en: "Private Name" };
  document.factBase.profile.email = "private@example.com";
  document.factBase.profile.phone = "+1-555-0100";
  document.factBase.profile.avatarUrl = "data:image/png;base64,private";
  const resume = projectResume(document.factBase, document.resumeViews[0]!);
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = {
    provider: "openai-compatible",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "fixture-key",
    model: "fixture-model",
    temperature: 0.3,
  };

  async function send(text?: string) {
    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]');
    assert.ok(textarea);
    if (text !== undefined) await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    const expectedCount = requests.length + 1;
    const sendButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]');
    assert.ok(sendButton);
    await flush(() => sendButton.click());
    for (let attempt = 0; attempt < 10 && requests.length < expectedCount; attempt += 1) await flush();
  }

  try {
    await flush(() => root.render(
      h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
        h(AgentCompanion, {...{sendChat:widgetChat}, onOpenWorkspace: () => {}, llmConfig, onOpenAiConfig: () => {}, resume }),
      ),
    ));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')?.click());

    const consent = dom.document.querySelector<HTMLButtonElement>('[aria-label="允许 Agent 读取简历字段"]');
    assert.ok(consent);
    assert.equal(consent.getAttribute("aria-pressed"), "false");
    await send(originalRequest);
    assert.equal(requests[0]?.context, undefined, "ordinary chat sends no resume fields without consent");

    await flush(() => consent.click());
    assert.equal(dom.document.querySelector<HTMLButtonElement>('[aria-label="已授权 Agent 读取简历字段"]')?.getAttribute("aria-pressed"), "true");
    assert.equal(requests.length, 1, "granting resume access must never dispatch a model request by itself");
    assert.match(dom.document.querySelector(".agent-companion-chat-notice")?.textContent ?? "", /已在本对话授权读取脱敏简历/);
    await send("请结合已授权简历继续整理三条面试自我介绍");
    assert.deepEqual((requests[1]?.messages as Array<{ role: string; content: string }>).map(({ role, content }) => ({ role, content })), [
      { role: "user", content: originalRequest },
      { role: "assistant", content: "当前尚未获得简历授权。" },
      { role: "user", content: "请结合已授权简历继续整理三条面试自我介绍" },
    ]);
    const shared = requests[1]?.context as { resumeSummary?: Record<string, unknown> } | undefined;
    assert.ok(shared?.resumeSummary?.headline || shared?.resumeSummary?.skills || shared?.resumeSummary?.recentExperience);
    const serialized = JSON.stringify(shared);
    assert.ok(!serialized.includes("绝不可发送的姓名"));
    assert.ok(!serialized.includes("Private Name"));
    assert.ok(!serialized.includes("private@example.com"));
    assert.ok(!serialized.includes("555-0100"));
    assert.ok(!serialized.includes("data:image"));

    const enabledConsent = dom.document.querySelector<HTMLButtonElement>('[aria-label="已授权 Agent 读取简历字段"]');
    assert.ok(enabledConsent);
    await flush(() => enabledConsent.click());
    const history = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-thread-history"]');
    assert.ok(history, "revoking consent archives the resume-shared conversation into thread history");
    await flush(() => history.click());
    assert.match(dom.document.querySelector('[data-testid="thread-history-item-legacy"]')?.textContent ?? "", /4 条 · 本机/);
    await flush(() => history.click());
    await send("撤销后问题");
    assert.equal(requests.length, 3);
    assert.equal(requests[2]?.context, undefined, "revoking consent takes effect on the next request");
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("Companion previews/removes local images and preserves authorized historical images on later turns", async () => {
  const requests: Array<Record<string, unknown>> = [];
  let replyNumber = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) {
      return Response.json({ runtimes: [{ id: "codex", name: "Codex", status: "available", version: "fixture", capabilities: ["text"] }] });
    }
    if (url.endsWith("/ui-chat-fixture") && init?.method === "POST") {
      requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      replyNumber += 1;
      return Response.json({ reply: { id: `image_reply_${replyNumber}`, role: "assistant", content: "我看到了这张图片。" } });
    }
    return Response.json({ success: true, message: "ready" });
  }) as typeof fetch;

  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = {
    provider: "openai-compatible",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "fixture-key",
    model: "fixture-model",
    temperature: 0.3,
  };

  async function chooseImage(name: string, type: string, size = "small-fixture-image") {
    const input = dom.document.querySelector<HTMLInputElement>('input[aria-label="选择对话图片"]');
    assert.ok(input);
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [new dom.File([size], name, { type })],
    });
    await flushImageRead(() => input.dispatchEvent(new dom.Event("change", { bubbles: true })));
  }

  try {
    await flush(() => root.render(
      h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
        h(AgentCompanion, {...{sendChat:widgetChat}, onOpenWorkspace: () => {}, llmConfig, onOpenAiConfig: () => {} }),
      ),
    ));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')?.click());

    await chooseImage("large.png", "image/png", "x".repeat(2_000_001));
    assert.match(dom.document.querySelector(".agent-companion-chat-attachment-error")?.textContent ?? "", /2 MB/);
    assert.equal(dom.document.querySelector(".agent-companion-chat-image-card"), null, "oversized images must not be staged");
    await chooseImage("unsupported.svg", "image/svg+xml");
    assert.match(dom.document.querySelector(".agent-companion-chat-attachment-error")?.textContent ?? "", /PNG、JPEG 或 WebP/);

    await chooseImage("draft.png", "image/png");
    const preview = dom.document.querySelector<HTMLImageElement>(".agent-companion-chat-image-card img");
    assert.ok(preview, "the selected image should be previewed locally before sending");
    assert.equal(requests.length, 0, "choosing an image must not contact the model");
    const removeButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="移除图片 draft.png"]');
    assert.ok(removeButton);
    await flush(() => removeButton.click());
    assert.equal(dom.document.querySelector(".agent-companion-chat-image-card"), null);

    await chooseImage("architecture.webp", "image/webp");
    assert.ok(dom.document.querySelector(".agent-companion-chat-image-card img"));
    assert.match(dom.document.querySelector(".agent-companion-chat-privacy-note")?.textContent ?? "", /完整对话历史随本轮及后续问题/);
    assert.doesNotMatch(dom.document.body.textContent ?? "", /图片只随本条消息|不会附加到后续问题/);
    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]');
    assert.ok(textarea);
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "请帮我解读这张架构图");
      textarea.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')?.click());
    for (let attempt = 0; attempt < 10 && !requests.length; attempt += 1) await flush();

    assert.equal(requests.length, 1);
    const messages = requests[0]?.messages as Array<Record<string, unknown>>;
    const sent = messages.at(-1);
    assert.equal(sent?.content, "请帮我解读这张架构图");
    const attachments = sent?.attachments as Array<{ name: string; mimeType: string; dataUrl: string }>;
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0]?.name, "architecture.webp");
    assert.equal(attachments[0]?.mimeType, "image/webp");
    assert.match(attachments[0]?.dataUrl ?? "", /^data:image\/webp;base64,/);
    assert.equal(dom.document.querySelector(".agent-companion-chat-image-attachments"), null, "a successful send clears the staged image");
    assert.ok(dom.document.querySelector('.agent-companion-chat-message.is-user .agent-companion-chat-sent-images img'), "sent image remains visible in the chat transcript");

    const followup = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]');
    assert.ok(followup);
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(followup, "再问一个不相关的问题");
      followup.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => dom.document.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')?.click());
    for (let attempt = 0; attempt < 10 && requests.length < 2; attempt += 1) await flush();
    assert.equal(requests.length, 2);
    const followupMessages = requests[1]?.messages as Array<Record<string, unknown>>;
    assert.deepEqual(followupMessages.find(message=>Array.isArray(message.attachments))?.attachments,attachments,"earlier authorized image bytes remain exact");
    assert.equal(followupMessages.at(-1)?.attachments,undefined,"the followup does not fabricate a new attachment");
    assert.equal(followupMessages.at(-1)?.content, "再问一个不相关的问题");
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("Companion explains when a known text-only model cannot receive an image", async () => {
  let chatRequests = 0;
  let openConfigCount = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    if (url.endsWith("/ui-chat-fixture") && init?.method === "POST") chatRequests += 1;
    return Response.json({ ok: true });
  }) as typeof fetch;

  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = {
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "fixture-key",
    model: "deepseek-chat",
    temperature: 0.3,
  };

  try {
    await flush(() => root.render(
      h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
        h(AgentCompanion, {...{sendChat:widgetChat}, onOpenWorkspace: () => {}, llmConfig, onOpenAiConfig: () => { openConfigCount += 1; } }),
      ),
    ));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')?.click());

    const input = dom.document.querySelector<HTMLInputElement>('input[aria-label="选择对话图片"]');
    assert.ok(input);
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [new dom.File(["fixture-image"], "resume.png", { type: "image/png" })],
    });
    await flushImageRead(() => input.dispatchEvent(new dom.Event("change", { bubbles: true })));

    assert.match(dom.document.querySelector(".agent-companion-chat-image-capability")?.textContent ?? "", /当前模型不支持图片输入/);
    const sendButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]');
    assert.ok(sendButton?.disabled, "sending is disabled for a known text-only model");
    const changeModel = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("更换模型"));
    assert.ok(changeModel);
    await flush(() => changeModel.click());
    assert.equal(openConfigCount, 1);
    assert.equal(chatRequests, 0, "an unsupported image is never posted to the chat endpoint");
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("Companion opens the image picker and stages pasted images without sending them", async () => {
  let chatRequests = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/runtimes")) return Response.json({ runtimes: [] });
    if (url.endsWith("/ui-chat-fixture") && init?.method === "POST") chatRequests += 1;
    return Response.json({ ok: true });
  }) as typeof fetch;

  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = {
    provider: "openai-compatible",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "fixture-key",
    model: "fixture-model",
    temperature: 0.3,
  };
  let pickerRequests = 0;
  let fallbackClicks = 0;

  try {
    await flush(() => root.render(
      h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
        h(AgentCompanion, {...{sendChat:widgetChat}, onOpenWorkspace: () => {}, llmConfig, onOpenAiConfig: () => {} }),
      ),
    ));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')?.click());

    const input = dom.document.querySelector<HTMLInputElement>('input[aria-label="选择对话图片"]');
    const attachButton = dom.document.querySelector<HTMLButtonElement>('button[aria-label="添加图片"]');
    assert.ok(input);
    assert.ok(attachButton);
    Object.defineProperty(input, "showPicker", {
      configurable: true,
      value: () => { pickerRequests += 1; throw new Error("picker unavailable"); },
    });
    input.click = () => { fallbackClicks += 1; };

    await flush(() => attachButton.click());
    assert.equal(pickerRequests, 1, "the user gesture should request the native picker");
    assert.equal(fallbackClicks, 1, "a blocked/unsupported showPicker call should fall back to input.click()");

    const textarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]');
    assert.ok(textarea);
    const pastedFile = new dom.File(["clipboard-image"], "clipboard.png", { type: "image/png" });
    const pasteEvent = new dom.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      configurable: true,
      value: {
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => pastedFile,
        }],
        files: [pastedFile],
      },
    });
    await flushImageRead(() => textarea.dispatchEvent(pasteEvent));

    assert.equal(pasteEvent.defaultPrevented, true, "image paste should not insert an empty string into the textarea");
    assert.ok(dom.document.querySelector('.agent-companion-chat-image-card img[alt="待发送图片：clipboard.png"]'), "pasted image should appear in the local preview");
    assert.equal(chatRequests, 0, "pasting an image must not send it to the model automatically");

    const textPaste = new dom.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(textPaste, "clipboardData", {
      configurable: true,
      value: { items: [{ kind: "string", type: "text/plain", getAsFile: () => null }], files: [] },
    });
    await flush(() => textarea.dispatchEvent(textPaste));
    assert.equal(textPaste.defaultPrevented, false, "ordinary text paste must remain untouched");
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("an Atlas diagnosis opens guided Agent chat as an editable draft without sending or sharing the resume", async () => {
  let chatRequests = 0;
  let consumed = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/ui-chat-fixture") && init?.method === "POST") chatRequests++;
    return Response.json({ runtimes: [] });
  }) as typeof fetch;
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "fixture", temperature: 0.3 };
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } },
      h(AgentCompanion, {...{sendChat:widgetChat}, onOpenWorkspace: () => {}, llmConfig, onOpenAiConfig: () => {},
        initialPrompt: "已保存 9 张，2 个来源未完成。先问我一个核对问题。", onPromptConsumed: () => { consumed++; } }))));
    const draft = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]');
    assert.ok(draft);
    assert.match(draft.value, /已保存 9 张.*先问我一个核对问题/);
    assert.equal(consumed, 1);
    assert.equal(chatRequests, 0, "the user decides whether to send the draft");
    assert.equal(dom.document.querySelector('[aria-label="已引用简历片段"]'), null);
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("Companion exposes local offline voice input trigger and renders nested inline code inside bold prose", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;
  dom.localStorage.setItem(
    "betterme.recovery.v1:companion:synthetic-voice-markdown",
    JSON.stringify({
      version: 1,
      value: {
        messages: [
          {
            id: "reply-bold-code",
            role: "assistant",
            content: "请补充 **可编辑简历字段（`resumeEditContext`）** 并确认约束。",
            meta: {
              provider: "custom",
              providerLabel: "https://generativelanguage.googleapis.com · gemini-4-hydrogen",
              model: "https://generativelanguage.googleapis.com · gemini-4-hydrogen",
              source: "agent-host",
              status: "ready",
              completeness: "complete",
              observedAt: "2026-12-06T08:40:00.000Z",
            },
          },
        ],
        draft: "",
        references: [],
        attachments: [],
        prompt: "",
        pending: false,
      },
    }),
  );
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const llmConfig: LlmConfig = { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "fixture", temperature: 0.3 };
  try {
    await flush(() =>
      root.render(
        h(
          UiPreferencesProvider,
          { initialPreferences: { locale: "zh", theme: "light" } },
          h(AgentCompanion, {
            workspaceKey: "synthetic-voice-markdown",
            sendChat: widgetChat,
            onOpenWorkspace: () => {},
            llmConfig,
            onOpenAiConfig: () => {},
          }),
        ),
      ),
    );
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')?.click());

    const strongCode = dom.document.querySelector(".agent-markdown-content strong code");
    assert.ok(strongCode, "inline code inside bold text should render as <code>");
    assert.equal(strongCode.textContent, "resumeEditContext");
    assert.doesNotMatch(dom.document.querySelector(".agent-markdown-content")?.textContent ?? "", /`/);

    const voiceBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="agent-companion-voice-trigger"]');
    assert.ok(voiceBtn, "composer should offer a local voice input trigger");
    assert.equal(voiceBtn.getAttribute("aria-expanded"), "false");
    await flush(() => voiceBtn.click());
    const voiceTray = dom.document.querySelector('[data-testid="agent-companion-voice-tray"]');
    assert.ok(voiceTray, "clicking voice trigger should open the inline local voice tray");
    assert.match(voiceTray.textContent ?? "", /离线 · 不上传音频/);
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭语音面板"]')?.click());
    assert.equal(dom.document.querySelector('[data-testid="agent-companion-voice-tray"]'), null);
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("the companion budgets compact shared material, shows progress and keeps the original turn on overflow", async t => {
  const { activatePrincipal } = await import("../src/lib/identity");
  const ownerId = "11111111-1111-4111-8111-111111111111";
  activatePrincipal({ id: ownerId, username: "test-preview", displayName: "Synthetic preview" });
  t.after(() => activatePrincipal(undefined));
  const { factBase, resumeViews: [view] } = createInitialDocument("2026-12-11T00:00:00.000Z");
  const example = factBase.experiences[0].claims[0];
  factBase.experiences[0].claims = Array.from({ length: 37 }, (_, i) => ({
    ...example, id: "case-" + i, text: { zh: `第 ${i} 项${"负责支付缓存模块的测试，未部署到生产环境。".repeat(4)}`, en: "Sample " + i },
  }));
  const resume = projectResume(factBase, view);
  const scope = "synthetic-paged-companion";
  const taskId = "ct_" + "b".repeat(32);
  const draft = "根据当前的简历有什么建议";
  const at = "2026-12-11T08:49:23.000Z";
  const reading = { page: 2, pages: 2, covered: 20, total: 38 };
  const saved: FreeChatTask = {
    id: taskId, kind: "free_chat", ownerId, workspaceKey: "companion:" + scope,
    rootScopeKey: scope, rootTaskId: taskId, objective: draft, status: "failed", revision: 3,
    error: "local_chat_context_limit", createdAt: at, updatedAt: at,
    sourceFingerprint: "synthetic", turn: 1, events: [], budget: { maxModelCalls: 6, maxActiveMs: 60000, maxToolCalls: 0 },
    usage: { modelCalls: 1, toolCalls: 0, activeMs: 12 }, runtimeBinding: { id: "synthetic", label: "模型", location: "local" },
    conversation: { messages: [] },
  };
  const reply: NonNullable<FreeChatTask["reply"]> = {
    id: "saved-reply", role: "assistant", content: "建议明确压测环境。",
    meta: { taskId, observedAt: at, provider: "ollama", model: "fixture", providerLabel: "http://127.0.0.1:1", source: "agent-host", status: "ready",
      runTrace: { startedAt: at, replyAt: at, modelCalls: 3, inputTokens: 507,
        contextBudget: { windowTokens: 8192, estimatedInputTokens: 1702, inputLimit: 7168, foldedReplies: 0, replyTokens: 768, counting: "tokenizer", fits: true },
        activity: [{ stage: "validating", reading: { ...reading, covered: 38 }, at, sequence: 4 },
          { stage: "generating", delivery: "draft", at, sequence: 5 }] } },
  };
  const finished = Promise.withResolvers<void>();
  let onReading: ((task: FreeChatTask) => void) | undefined;
  const started = t.mock.method(defaultFreeChatTaskClient, "resume", async ({ onAgUiState, onTask }: Parameters<typeof defaultFreeChatTaskClient.resume>[0]) => {
    onReading = onTask;
    onAgUiState?.({ taskId, revision: 4, status: "running", cursor: 3, usage: saved.usage, action: null, chatStage: "generating",
      chatActivity: [{ at, sequence: 3, stage: "generating", reading }] });
    await finished.promise;
    return { ...saved, status: "awaiting_answer", error: undefined, reply,
      conversation: { ...saved.conversation, messages: [...saved.conversation.messages, reply] } } satisfies FreeChatTask;
  });
  t.mock.method(defaultFreeChatTaskClient, "get", async () => saved);
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentCompanion, {
      workspaceKey: scope, resume, resumeView: view, factBase,
      llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", model: "fixture", apiKey: "", temperature: 0 },
      onOpenWorkspace() {}, onOpenAiConfig() {},
      sendChat: async ({ messages, context }) => {
        saved.conversation = { messages: messages.map(message => ChatMessageSchema.parse(message)), context };
        throw new FreeChatTaskError("本轮超限", "local_chat_context_limit", taskId);
      },
    }))));
    const click = (label: string) => flush(() => dom.document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    await click("打开 Agent 伴侣");
    const meter = dom.document.querySelector('[data-testid="agent-companion-composer-context"]')!;
    const composer = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    const type = (text: string) => flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, text);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await type(draft);
    assert.equal(meter.getAttribute("data-pressure"), null);
    await click("允许 Agent 读取简历字段");
    assert.equal(meter.getAttribute("data-pressure"), "batch");
    assert.match(meter.textContent ?? "", /分段阅读.*预估窗口4,096 tokens/s);
    await type(draft.repeat(400));
    assert.equal(meter.getAttribute("data-pressure"), "over", "oversize user input cannot be paged like a resume");
    await type(draft);
    await click("发送消息");
    assert.equal(saved.conversation.context?.resumeEditContext?.experiences[0].claims.length, 37);
    assert.ok(saved.conversation.context?.resumeSummary?.recentExperience);
    assert.equal(composer.value, draft);
    const retry = dom.document.querySelector<HTMLButtonElement>(".agent-companion-storage-actions .is-primary")!;
    assert.equal(retry.textContent?.trim(), "原处重试");
    assert.equal(started.mock.callCount(), 0);
    await type("已修改本次请求");
    await flush(() => retry.click());
    assert.equal(started.mock.callCount(), 0, "avoid replaying a replaced draft");
    assert.equal(composer.value, "已修改本次请求");
    await type(draft);
    const savedClaim = saved.conversation.context!.resumeEditContext!.experiences[0].claims[0];
    const originalText = savedClaim.text;
    savedClaim.text = "另一份简历的旧经历";
    await flush(() => retry.click());
    assert.equal(started.mock.callCount(), 0, "avoid replaying a changed resume");
    assert.match(dom.document.body.textContent ?? "", /当前简历或授权已变化/);
    savedClaim.text = originalText;
    await flush(() => retry.click());
    assert.equal(started.mock.callCount(), 1);
    assert.match(dom.document.querySelector(".agent-companion-live-run-head")?.textContent ?? "", /第 2\/2 批/);
    const pending: FreeChatTask = { ...saved, status: "running", error: undefined,
      readingPreview: { turn: 1, sourceFingerprint: saved.sourceFingerprint, content: "**E1.1**　已核验的临时建议" } };
    const preview = () => dom.document.querySelector('[data-testid="companion-reading-preview"]');
    for (const invalid of [{ turn: 2 }, { workspaceKey: "other" }, { ownerId: "other" },
      { sourceFingerprint: "other" }, { rootScopeKey: "other" }, { status: "paused" as const }]) {
      await flush(() => onReading?.({ ...pending, ...invalid }));
      assert.equal(preview(), null);
    }
    await flush(() => onReading?.(pending));
    assert.match(preview()?.textContent ?? "", /首条建议.*E1\.1.*已核验的临时建议/);
    assert.equal(preview()?.querySelector(".agent-markdown-content strong")?.textContent, "E1.1");
    assert.doesNotMatch(dom.document.querySelector(".agent-companion-chat-thread")?.textContent ?? "", /已核验的临时建议/);
    await flush(() => onReading?.({ ...pending, status: "interrupted" }));
    assert.equal(preview(), null);
    await flush(() => onReading?.(pending));
    await flush(() => finished.resolve());
    assert.equal(preview(), null);
    assert.doesNotMatch(dom.document.body.textContent ?? "", /已核验的临时建议/);
    assert.equal(composer.value, "");
    assert.ok(meter.hasAttribute("hidden"));
    assert.match(dom.document.querySelector(".agent-companion-run-trace")?.textContent ?? "", /已读 38\/38 条原句.*成稿预计输入.*按模型词表计数.*最后一次调用实耗/s);
    assert.match(meter.textContent ?? "", /上次运行窗口8,192 tokens/);
    assert.ok(dom.document.querySelector('[aria-label="已授权 Agent 读取简历字段"]'));
  } finally {
    finished.resolve();
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("a local context limit keeps the full draft and offers a fresh conversation", async () => {
  globalThis.fetch = async () => Response.json({ runtimes: [] });
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const draft = "请保留下面这段资料原文。".repeat(320);
  let calls = 0;
  try {
    await flush(() => root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentCompanion, {
      workspaceKey: "synthetic-local-context-limit",
      llmConfig: { provider: "ollama", baseUrl: "http://127.0.0.1:1/v1", model: "fixture", apiKey: "", temperature: 0 },
      onOpenWorkspace() {}, onOpenAiConfig() {},
      sendChat: async () => { calls++; throw new FreeChatTaskError("本轮空间不足", "local_chat_context_limit"); },
    }))));
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
    const composer = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, draft);
      composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    assert.equal(dom.document.querySelector('[data-testid="agent-companion-composer-context"]')?.getAttribute("data-pressure"), "over");
    await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
    assert.equal(calls, 1);
    assert.equal(composer.value, draft);
    assert.match(dom.document.body.textContent ?? "", /本地模型放不下本轮材料.*草稿已保留/s);
  } finally {
    await flush(() => root.unmount());
    globalThis.fetch = originalFetch;
  }
});
