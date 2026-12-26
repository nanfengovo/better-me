/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";
import { getQuickJS } from "quickjs-emscripten";
import type { AdaptiveBlock, AgentExecutionEvent } from "@better-me/agent-contracts";
import { evaluateInteractiveUiInQuickJs } from "@better-me/agent-contracts/interactive-ui-worker";
import type { AgentCompanionThreadProps } from "../src/components/agent-workspace/AgentCompanionThread";
import type { ChatMessage } from "../src/services/agent-client";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
const dom = new Window({ url: "https://thread.invalid/" });
const React = await import("react");
for (const [name, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
  React, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { setInteractiveUiEvaluatorFactoryForTest } = await import("../src/services/interactive-ui-session");
const { AgentCompanionThread } = await import("../src/components/agent-workspace/AgentCompanionThread");
const { useAgentSpeech } = await import("../src/components/AgentSpeechControl");
const { activatePrincipal, identityGenerationSnapshot } = await import("../src/lib/identity");
const { createInitialExecutionState, applyExecutionEvent } = await import("../src/components/agent-visualizer/execution-state");
const { act } = React;
test.beforeEach(async () => {
  const engine = await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(() => ({
    async evaluate(request) { return evaluateInteractiveUiInQuickJs(engine,request); },
    dispose() {},
  }));
});
test.afterEach(() => { setInteractiveUiEvaluatorFactoryForTest(null); });

const edit = (area:HTMLTextAreaElement,value:string) => act(async () => {
  Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(area,value);
  area.dispatchEvent(new Event("input",{bubbles:true}));
});
const owner = { id: "00000000-0000-4000-8000-000000000001", username: "fixture", displayName: "Fixture" };
const taskId = "ct_" + "a".repeat(32);
const attemptId = "00000000-0000-4000-8000-000000000005";
const user: ChatMessage = { id: "question", role: "user", content: "Practice", hostTaskId: taskId, uiMode:"auto", adaptiveUi:true };
const draft: AdaptiveBlock = { type: "draft", label: "Write", hint: "Use 50 words" };
const prose: AdaptiveBlock = { type: "text", text: "One visible sentence." };
const timestamp = "2026-12-25T10:00:00Z";
const committed: ChatMessage = {
  role: "assistant", id: "answer", content: prose.text, adaptive: [draft, prose],
  meta: { taskId, status: "ready", source: "agent-host", completeness: "complete", provider: "ollama",
    providerLabel: "Ollama", model: "mock", observedAt: timestamp },
};
type Frame = Extract<AgentExecutionEvent, {type:"reply_block_progress"}>;
function frame(blockIndex: number, adaptive: AdaptiveBlock | undefined, options: Partial<Frame> = {}): Frame {
  return { type:"reply_block_progress", taskId, attemptId, adaptiveUserId:user.id, timestamp, seq:blockIndex+1,
    blockIndex, status:adaptive ? "ready" : "declared", adaptiveType:adaptive?.type ?? "draft", adaptive, ...options };
}
function stream(...events: Frame[]) {
  return events.reduce(applyExecutionEvent, { ...createInitialExecutionState({ taskId }), previewPrincipalId: owner.id,
    previewIdentityGeneration: identityGenerationSnapshot() } as ReturnType<typeof createInitialExecutionState>);
}
async function fixture(t: TestContext) {
  activatePrincipal(owner);
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const copied: string[] = [];
  const staged: string[] = [];
  const base = {
    chatThreadRef: React.createRef<HTMLDivElement>(), t: (zh: string) => zh, isDark: false,
    freeDialogue: true, practiceVisible: true, shareResumeContext:false, chatReferences: [], chatAttachments: [],
    rootScopeKey: "fixture", postRunSummaries: {}, recoveringReply:false, onScroll: () => true, chatLoading:true,
    onStageDraft: (text:string) => { staged.push(text); return true; },
    onStagePracticeInCleanChat: () => true, onCopyAction:(text:string)=>copied.push(text),
    readReplyTrace: async () => undefined,
    liveTaskProgress: { taskId, status: "running", revision:1, cursor: 0, usage:{modelCalls:1,toolCalls:0,activeMs:0}, action:null },
    chatMessages:[user],
  } as unknown as AgentCompanionThreadProps;
  type FixtureProps = Partial<AgentCompanionThreadProps> & { conversation?: string };
  function Harness({ conversation = "fixture", ...props }: FixtureProps) {
    const speech = useAgentSpeech(conversation, true);
    return <UiPreferencesProvider><AgentCompanionThread {...base} {...props} speech={speech}/></UiPreferencesProvider>;
  }
  const render = (props: FixtureProps) => act(async () => { root.render(<Harness {...props} />); });
  const preview = (...events: Frame[]) => render({liveExecutionState:stream(...events)});
  const finish = (reply = committed) => render({ chatMessages:[user,reply], chatLoading:false, liveExecutionState:null,
    liveTaskProgress:undefined,typingReplyId:reply.id });
  const area = () => host.querySelector("textarea");
  const slots = () => [...host.querySelectorAll("[data-adaptive-type]")];
  const review = () => [...host.querySelectorAll("button")].find(item=>item.textContent==="起草点评请求");
  t.after(async () => { await act(async () => { root.unmount(); }); host.remove(); activatePrincipal(undefined); });
  return { host, render, preview, finish, area, slots, copied, staged, review };
}

test("an open, empty free conversation offers the owner's existing goal without creating anything", async t => {
  const { defaultAgentPlanClient } = await import("../src/services/agent-plan-client");
  const list = t.mock.method(defaultAgentPlanClient, "list", async () => [
    { ownerId: owner.id, domain: "growth-goal-v1", id: "g1", title: "Example", northStar: "Finish" },
  ]);
  const create = t.mock.method(defaultAgentPlanClient, "create", async () => { throw new Error("Unexpected write"); });
  const f = await fixture(t);
  await f.render({chatMessages:[],chatLoading:false,practiceVisible:false});
  assert.equal(list.mock.callCount(),0);
  await f.render({chatMessages:[],chatLoading:false});
  assert.match(f.host.textContent ?? "",/继续成长/);
  assert.equal(list.mock.callCount(),1);
  assert.equal(create.mock.callCount(),0);
});

test("an identical message in another conversation or root scope starts with a clean editor", async t => {
  const f = await fixture(t);
  const history = {chatMessages:[user,committed],chatLoading:false};
  await f.render(history);
  const original = f.area()!;
  await edit(original,"Keep this in the first chat");
  await f.render({...history,conversation:"another"});
  assert.notEqual(f.area(),original);
  assert.equal(f.area()?.value,"");
  const second = f.area()!;
  await edit(second,"Keep this in the second chat");
  await f.render({...history,conversation:"another",rootScopeKey:"different root"});
  assert.notEqual(f.area(),second);
  assert.equal(f.area()?.value,"");
});

test("Host slots advance in order and retain the original draft node and focus through commit", async t => {
  const f = await fixture(t);
  await f.preview(frame(1,prose));
  assert.equal(f.slots().length,0);
  await f.preview(frame(0,undefined));
  assert.equal(f.slots()[0]?.getAttribute("data-adaptive-status"),"layout");
  await f.preview(frame(0,draft));
  const input = f.area()!;
  assert.ok(input);
  input.focus();
  await edit(input,"Local private edit");
  await f.preview(frame(0,draft),frame(1,prose));
  assert.equal(f.review()?.disabled,true);
  assert.equal(f.host.querySelector("[data-native-block-preview]"),null);
  await f.finish();
  assert.equal(f.area(),input);
  assert.equal(document.activeElement,input);
  assert.equal(input.value,"Local private edit");
  assert.equal(f.review()?.disabled,false);
  await act(async () => { f.review()!.click(); });
  assert.ok(f.staged[0]?.endsWith("Local private edit"));
  assert.equal(f.host.textContent?.split(prose.text).length,2);
  assert.ok(f.host.querySelector('[aria-label="本机朗读"]'));
  await act(async () => { f.host.querySelector<HTMLButtonElement>('[aria-label="复制回复"]')!.click(); });
  assert.deepEqual(f.copied,[prose.text]);
  await f.render({chatMessages:[user,committed,{...user,id:"again"},{...committed,id:"again-reply"}],chatLoading:false});
  assert.equal(f.slots().length,4);
  await act(async () => { f.review()!.click(); });
  assert.equal(f.staged.length,1);
});

test("a rejected slot does not renumber later drafts, even with identical contents", async t => {
  const f = await fixture(t);
  await f.preview(frame(0,draft),frame(1,undefined,{ status:"degraded" }),frame(2,draft));
  const [first,second] = f.host.querySelectorAll("textarea");
  assert.ok(first && second);
  await edit(first,"First edit");
  await edit(second,"Second edit");
  second.focus();
  await f.finish({ ...committed, adaptive:[draft,draft], documentFailure:{kind:"partial",rejected:[1]},
    meta:{...committed.meta!,completeness:"partial"} });
  const after = f.host.querySelectorAll("textarea");
  assert.equal(after[0],first);
  assert.equal(after[1],second);
  assert.equal(document.activeElement,second);
  assert.equal(after[1]?.value,"Second edit");
  assert.match(f.host.textContent ?? "",/部分交互未能交付，已保留可用内容。/);
});

test("task, attempt, changed content, account and untrusted final replies cannot inherit local input", async t => {
  const f = await fixture(t);
  await f.preview(frame(0,draft,{adaptiveUserId:"old-turn"}));
  assert.equal(f.slots().length,0);
  await f.preview(frame(0,draft,{taskId:"wrong-task"}));
  assert.equal(f.slots().length,0);
  await f.preview(frame(0,draft));
  const first = f.area()!;
  assert.ok(first);
  first.value = "First";
  await f.preview(frame(0,draft,{attemptId:"00000000-0000-4000-8000-000000000006"}));
  const next = f.area()!;
  assert.notEqual(next,first);
  await f.finish({...committed,adaptive:[{ ...draft, hint:"Changed" },prose]});
  assert.notEqual(f.area(),next);
  await f.preview(frame(0,draft));
  const beforeTask = f.area()!;
  await f.finish({...committed,meta:{...committed.meta!,taskId:"other-task"}});
  assert.notEqual(f.area(),beforeTask);
  await f.finish({...committed,meta:{...committed.meta!,source:"browser-direct"}});
  assert.equal(f.slots().length,0);
  await f.preview(frame(0,draft));
  await act(async () => { activatePrincipal({...owner,id:"00000000-0000-4000-8000-000000000002"}); });
  assert.equal(f.slots().length,0);
});

test("shared sources and apps stay as typed skeletons until commit; stopped runs remove previews", async t => {
  const f = await fixture(t);
  const app:AdaptiveBlock = {type:"app",title:"Sample",source:'return <Text text="Run after commit"/>;'};
  await f.render({shareResumeContext:true,liveExecutionState:stream(frame(0,prose))});
  assert.equal(f.slots()[0]?.getAttribute("data-adaptive-status"),"layout");
  await f.preview(frame(0,app));
  assert.equal(f.slots()[0]?.getAttribute("data-adaptive-status"),"layout");
  assert.doesNotMatch(f.host.textContent ?? "",/Run after commit/);
  await f.render({chatLoading:false,liveExecutionState:stream(frame(0,prose))});
  assert.equal(f.slots().length,0);
  await f.finish({...committed,adaptive:[app]});
  assert.match(f.slots()[0]!.textContent!,/Run after commit/);
});

async function openCompanion(t: TestContext, first: "preview" | "rejected" | "unconfirmed") {
  const { AgentCompanion } = await import("../src/components/AgentCompanion");
  const { defaultFreeChatTaskClient, FreeChatTaskError } = await import("../src/services/free-chat-task-client");
  const { ChatMessageSchema } = await import("@better-me/agent-contracts");
  const { privateStorage } = await import("../src/lib/identity");
  const { CompanionRecoverySchema } = await import("../src/lib/advisor-recovery");
  const workspaceKey = "synthetic-adaptive-" + first;
  const journal = () => CompanionRecoverySchema.parse(
    JSON.parse(privateStorage.getItem("betterme.recovery.v1:companion:" + workspaceKey)!).value,
  );
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({runtimes:[]});
  activatePrincipal(owner);
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const gate = Promise.withResolvers<void>();
  const sent: ChatMessage[][] = [];
  t.mock.method(defaultFreeChatTaskClient,"send",async (request:Parameters<typeof defaultFreeChatTaskClient.send>[0]) => {
    const messages = request.messages.map(item => ChatMessageSchema.parse(item));
    sent.push(request.messages);
    const last = messages.at(-1)!;
    if (sent.length === 1) {
      const task: Parameters<NonNullable<typeof request.onTask>>[0] = {
        id:taskId, ownerId:owner.id, workspaceKey:request.workspaceKey, rootScopeKey:request.rootScopeKey,
        kind:"free_chat", status:"running", objective:"test", revision:1, sourceFingerprint:"test", turn:1, events:[],
        runtimeBinding:{id:"test",location:"local",label:"test"}, conversation:{messages},
        budget:{maxActiveMs:60000,maxModelCalls:4,maxToolCalls:0},usage:{activeMs:0,modelCalls:1,toolCalls:0},
        createdAt:timestamp,updatedAt:timestamp,
      };
      if (first !== "preview") {
        if (first === "rejected") request.onTask?.({...task,status:"failed",error:"invalid_plain_chat_reply"});
        throw new FreeChatTaskError("Rejected reply","invalid_plain_chat_reply",taskId);
      }
      request.onTask?.(task);
      request.onExecutionEvent?.(frame(0,draft,{adaptiveUserId:last.id}));
      await gate.promise;
      return committed;
    }
    return {...committed,id:"next",content:"Second turn",adaptive:undefined};
  });
  const flush = (fn:()=>void) => act(async () => {
    fn();
    await new Promise<void>(done => setImmediate(done));
  });
  const click = (label:string) => flush(() => {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="'+label+'"]')!;
    assert.ok(button && !button.disabled,label);
    button.click();
  });
  const send = async (text:string) => {
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
    await edit(textarea,text);
    await click("发送消息");
  };
  t.after(async () => {
    gate.resolve();
    await flush(() => root.unmount());
    host.remove();
    activatePrincipal(undefined);
    globalThis.fetch = originalFetch;
    dom.localStorage.clear();
  });
  await flush(() => root.render(<UiPreferencesProvider>
    <AgentCompanion workspaceKey={workspaceKey}
      llmConfig={{provider:"ollama",baseUrl:"http://127.0.0.1:1",model:"fixture",apiKey:"",temperature:0}}
      onOpenAiConfig={()=>{}} onOpenWorkspace={()=>{}}/>
  </UiPreferencesProvider>));
  await click("打开 Agent 伴侣");
  return { send, sent, journal, host, gate, flush };
}

test("a rejected first turn keeps its Host receipt and editable draft, then continues with both user messages", async t => {
  const { send, sent, journal, host } = await openCompanion(t,"rejected");
  await send("First attempt");
  assert.equal(sent.length,1);
  assert.match(host.querySelector("[data-testid=agent-companion-chat-thread]")?.textContent ?? "",/First attempt/);
  assert.equal(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')?.value,"First attempt");
  assert.equal(journal().pending,false);
  assert.equal(journal().messages[0]?.hostTaskId,taskId);
  assert.equal(journal().draft,"First attempt");
  await send("A revised question");
  assert.equal(sent.length,2);
  assert.deepEqual(sent[1]?.map(message => message.content),["First attempt","A revised question"]);
  assert.equal(sent[1]?.[0]?.id,sent[0]?.[0]?.id);
  assert.notEqual(sent[1]?.[1]?.id,sent[0]?.[0]?.id);
  assert.ok(sent[1]?.every(message => !("hostTaskId" in message)));
});

test("a rejected request without a matching Host snapshot restores only the draft", async t => {
  const { send, journal } = await openCompanion(t,"unconfirmed");
  await send("Not acknowledged");
  assert.equal(journal().messages.length,0);
  assert.equal(journal().draft,"Not acknowledged");
});

test("normal Companion requests opt in; old presentation and preview edits stay out of the next request", async t => {
  const { send, sent, host, gate, flush } = await openCompanion(t,"preview");
  await send("Let's practice.");
  assert.equal(sent[0]?.at(-1)?.uiMode,"auto");
  assert.equal(sent[0]?.at(-1)?.adaptiveUi,true);
  const area = host.querySelector<HTMLTextAreaElement>("[data-adaptive-type=draft] textarea");
  assert.ok(area);
  await edit(area,"LOCAL EDIT");
  await flush(() => gate.resolve());
  assert.equal(host.querySelector("[data-adaptive-type=draft] textarea"),area);
  assert.equal(area.value,"LOCAL EDIT");
  await send("One more.");
  assert.equal(sent[1]?.at(-1)?.adaptiveUi,true);
  assert.ok(sent[1]?.some(message => message.role==="assistant" && message.content===prose.text));
  assert.ok(sent[1]?.every(message => !("adaptive" in message)));
  assert.doesNotMatch(JSON.stringify(sent[1]),/LOCAL EDIT/);
  const cycle = host.querySelector<HTMLButtonElement>(".agent-companion-ui-mode")!;
  await flush(() => cycle.click());
  await flush(() => cycle.click());
  await send("Only text.");
  assert.equal(sent[2]?.at(-1)?.uiMode,"text");
  assert.equal(sent[2]?.at(-1)?.adaptiveUi,undefined);
});

test("sent feedback can be inspected and compared only with the preceding view of the same task",async t=>{
  const f=await fixture(t);
  const comment={...user,id:"second",content:'Simplify.\n\n[UI feedback]\n{"type":"checklist","title":"Checklist","changes":2}'};
  const before={...committed,adaptive:[{type:"checklist" as const,title:"Checklist",items:["a","b"]}]};
  const after={...committed,id:"result",adaptive:[{type:"checklist" as const,title:"Checklist",items:["one"]}]};
  await f.render({chatMessages:[user,before,comment,after],chatLoading:false});
  assert.match(f.host.querySelector(".bm-adaptive-note code")!.textContent!,/"changes":2/);
  const link=f.host.querySelector<HTMLButtonElement>(".bm-adaptive-revise button");
  assert.ok(link);
  const original=f.host.querySelector<HTMLElement>("article[data-adaptive-task]")!;
  let scrolled=false;
  original.scrollIntoView=()=>{scrolled=true;};
  await act(async()=>{link.click();});
  assert.ok(scrolled);
  await f.render({chatMessages:[user,{...before,meta:{...before.meta!,taskId:"other"}},comment,after],chatLoading:false});
  assert.equal(f.host.querySelector(".bm-adaptive-revise"),null);
});
