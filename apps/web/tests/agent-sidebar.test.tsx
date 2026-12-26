import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window, type HTMLButtonElement, type HTMLTextAreaElement, type HTMLSelectElement, type HTMLOptionElement, type HTMLInputElement, type HTMLElement, type HTMLDialogElement } from "happy-dom";
import { readFileSync } from "node:fs";
import { createMemoryAgentRepository, emptyAgentState } from "../src/lib/betterme-agent/storage";
import type { WritingReply, WritingSource } from "../src/lib/resume-copilot";
import { defaultUnderstandingClient, type UnderstandingClient } from "../src/services/understanding-client";
registerHooks({ load(url, context, next) { return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context); } });
const dom = new Window({ url: "http://sidebar-fixture.invalid" });
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
  ResizeObserver: dom.ResizeObserver, MutationObserver: dom.MutationObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), React, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => Response.json({ runtimes: [], data: [{ id: "fixture" }] }),
})) { originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); }
const { createRoot } = await import("react-dom/client");
const { act } = React;
const { AgentSidebarProvider, AgentSettingsPanel, useAgentSidebar } = await import("../src/components/AgentSidebar");
const { ResumeWritingCopilot } = await import("../src/components/ResumeWritingCopilot");
const { AgentCompanion } = await import("../src/components/AgentCompanion");
const { BetterMeAgentCenter, AgentContinuityButton } = await import("../src/components/BetterMeAgentCenter");
const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { AgentTopBarStatus } = await import("../src/components/AgentTopBarStatus");
const source: WritingSource = { targetRef: { kind: "claim_text", experienceId: "fictional", claimId: "claim", locale: "zh" }, text: "参与接口开发，负责项目维护。", label: "隔离经历" };
const config = { provider: "ollama" as const, baseUrl: "http://fixture.invalid/v1", model: "fixture", apiKey: "", temperature: 0 };
let root: ReturnType<typeof createRoot> | undefined;
let active = true;
let repository = createMemoryAgentRepository();
let resolveWriting: (reply: WritingReply) => void;
let resolveChat: () => void;
let writingSignal: AbortSignal | undefined, chatSignal: AbortSignal | undefined;
let writingMemory: string | undefined, chatInput: string | undefined;
function FixtureSettings() {
  const sidebar = useAgentSidebar();
  return <AgentSettingsPanel active={Boolean(sidebar?.open && sidebar.tab === "settings")} />;
}
async function render(understandingClient?: UnderstandingClient, hideLauncher = false) {
  if (!root) { const element = dom.document.createElement("div"); dom.document.body.append(element); root = createRoot(element as unknown as Element); }
  await act(async () => root!.render(<UiPreferencesProvider><BetterMeAgentProvider workspaceKey="isolated-sidebar" repository={repository}><AgentSidebarProvider understandingClient={understandingClient} hideLauncher={hideLauncher}>
    <div hidden={!active} id="resume-page"><ResumeWritingCopilot sessionKey="sidebar" active={active} sources={[source]} config={config} onFocus={() => {}} onApply={async () => ({ ok: true, message: "isolated" })}
      generate={async (_config, _source, _answer, signal, _fetch, _context, shared) => { writingSignal = signal; writingMemory = shared; return new Promise(resolve => { resolveWriting = resolve; }); }}><div className="fixture-paper">纸张</div></ResumeWritingCopilot></div>
    <AgentTopBarStatus config={null} active={false} onNavigateToAgent={() => assert.fail("must open the single sidebar")} onOpenAiConfig={() => assert.fail("must not open a separate modal")} />
    <AgentContinuityButton /><BetterMeAgentCenter onNavigate={() => {}} />
    <div className="fixture-system-settings"><FixtureSettings /></div>
    <AgentCompanion llmConfig={config} onOpenWorkspace={() => {}} onOpenAiConfig={() => {}} sendChat={async input => {
      chatSignal = input.signal; chatInput = JSON.stringify({ messages: input.messages, context: input.context }); await new Promise<void>(resolve => { resolveChat = resolve; });
      return { id: crypto.randomUUID(), role: "assistant", content: "同一侧栏的完整回复", createdAt: new Date().toISOString() };
    }} />
  </AgentSidebarProvider></BetterMeAgentProvider></UiPreferencesProvider>));
}
async function click(text: string) {
  const button = [...dom.document.querySelectorAll("button")].find(item => item.textContent?.trim() === text || item.getAttribute("aria-label") === text);
  assert.ok(button, text);
  const details = button.closest("details");
  if (details && !details.open) {
    await act(async () => details.querySelector("summary")!.click());
    assert.equal(details.open, true, "expand the section before using its controls");
  }
  await act(async () => button.click());
  if (text === "收起 BetterMe Agent") await act(async () => dom.document.querySelector(".agent-sidebar")?.dispatchEvent(new dom.AnimationEvent("animationend", { animationName: "agent-sidebar-exit", bubbles: true })));
}
async function fill(selector: string, value: string) {
  await act(async () => { const field = dom.document.querySelector(selector); assert.ok(field, selector); Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(field, value); field.dispatchEvent(new dom.Event("input", { bubbles: true })); });
}
afterEach(async () => { await act(async () => { root?.unmount(); root = undefined; }); dom.document.body.replaceChildren(); dom.localStorage.clear(); repository = createMemoryAgentRepository(); active = true; writingSignal = undefined; chatSignal = undefined; });
after(() => { dom.happyDOM.abort(); for (const [key, value] of originals) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); } });

test("opening Tools directly mounts source controls without opening the Agent sidebar first", async () => {
  const { DeferredWorkspaceOverlays } = await import("../src/app-shell/AppStatusFooter");
  const { loadGlobalWorkspaceOverlays } = await import("../src/app-shell/workspace-preload");
  const { createInitialDocument } = await import("@better-me/storage");
  const element = dom.document.createElement("div");
  dom.document.body.append(element);
  root = createRoot(element as unknown as Element);
  type OverlayProps = React.ComponentProps<typeof DeferredWorkspaceOverlays>["overlayProps"];
  const doc = createInitialDocument();
  // Other dialogs are closed. Only supply the data used by the settings and companion surfaces.
  const overlayProps: Partial<OverlayProps> = {
    doc, activeResume: doc.resumeViews[0], llmConfig: config,
    navigationRecovery: { error: "", restored: false, download() {} }, commandItems: [], t: zh => zh,
  };
  const showTools = async (visible: boolean) => act(async () => {
    root!.render(<UiPreferencesProvider>
      <BetterMeAgentProvider workspaceKey="isolated-sidebar" repository={repository}>
        <AgentSidebarProvider hideLauncher>
          <AgentSettingsPanel active={visible} />
          <DeferredWorkspaceOverlays hasOpenOverlay={false} overlayProps={overlayProps as OverlayProps} />
        </AgentSidebarProvider>
      </BetterMeAgentProvider>
    </UiPreferencesProvider>);
  });
  const source = () => element.querySelector(".agent-sidebar-slot-companion-settings .agent-base-source-field select");
  await showTools(false);
  assert.equal(source(), null, "visiting another settings tab should not load the companion");
  await showTools(true);
  await act(async () => { await loadGlobalWorkspaceOverlays(); });
  const mounted = source();
  assert.ok(mounted, "directly opening Tools should populate the portal");
  assert.equal(element.querySelector(".agent-layout")?.classList.contains("is-agent-open"), false);
  await showTools(false);
  await showTools(true);
  assert.equal(source(), mounted, "tab changes should preserve the mounted controls");
});

test("desktop Agent width supports keyboard adjustment and reset", async () => {
  await render(); await click("打开 BetterMe Agent");
  const separator = dom.document.querySelector<HTMLElement>('[role="separator"][aria-label="调节 Agent 面板宽度"]');
  const layout = dom.document.querySelector<HTMLElement>(".agent-layout");
  assert.ok(separator); assert.ok(layout);
  assert.equal(separator.getAttribute("aria-valuenow"), "380");
  await act(async () => separator.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "388px");
  await act(async () => separator.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true })));
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
});

test("memory task cards separate status and source without clipping any task detail or changing records", async () => {
  const state = emptyAgentState("isolated-sidebar"); state.revision = 1;
  const detail = `第一行保留换行\n${"完整任务细节 · C#/.NET · ".repeat(180)}末尾哨兵`;
  state.tasks.push({ id: "synthetic-completed", origin: "companion", label: "核对工业软件经历", destination: "本机 Codex", status: "completed", detail, memoryIds: [], at: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await repository.save(state, 0);
  await render(); await click("BetterMe Agent · 记忆与进度");
  const card = dom.document.querySelector(".betterme-agent-task-card"); assert.ok(card);
  assert.equal(card.querySelector(".betterme-agent-task-heading > strong")?.textContent, "核对工业软件经历");
  assert.equal(card.querySelector('[data-status="completed"]')?.textContent, "已完成");
  assert.equal(card.querySelector(".betterme-agent-task-meta")?.textContent, "Agent 伴侣 · 本机 Codex");
  assert.equal(card.querySelector(".betterme-agent-task-detail")?.textContent, detail);
  assert.ok(card.querySelector("button")?.textContent?.includes("回到来源"));
  await click("对话历史"); await click("任务");
  assert.deepEqual(await repository.load("isolated-sidebar"), state, "visual navigation does not mutate stored task data");
});

test("memory empty state keeps backup and export reachable without presenting a fake task", async () => {
  await render(); await click("BetterMe Agent · 记忆与进度");
  assert.equal(dom.document.querySelectorAll(".betterme-agent-task-card").length, 0);
  assert.match(dom.document.querySelector(".betterme-agent-empty")?.textContent ?? "", /从简历伴写、自由对话或职业成长开始/);
  assert.equal(dom.document.querySelector(".betterme-agent-save")?.getAttribute("data-state"), "saved");
  assert.ok(dom.document.querySelector(".agent-backup > summary"));
  assert.ok([...dom.document.querySelectorAll(".betterme-agent-center > footer button")].some(button => button.textContent === "下载 Agent 记录"));
});

test("one sidebar owns writing, memory and tools; preview never contains the conversation", async () => {
  dom.localStorage.setItem("autosave-sentinel", "disabled");
  await render(); await click("检查当前简历");
  assert.equal(dom.document.querySelectorAll(".agent-sidebar").length, 1);
  assert.equal(dom.document.querySelectorAll('[role="dialog"]').length, 0);
  assert.equal(dom.document.querySelector(".writing-shell .writing-agent-pane"), null);
  assert.ok(dom.document.querySelector(".agent-sidebar .writing-agent-pane"));
  assert.equal(dom.document.querySelectorAll(".writing-document .fixture-paper").length, 1);
  assert.equal(dom.document.querySelector(".writing-shell.has-agent-pane"), null);
  await click("模型与工具");
  assert.ok(dom.document.querySelector(".fixture-system-settings .agent-companion-tools"));
  assert.equal(dom.document.querySelector(".agent-sidebar .agent-companion-tools"), null, "configuration belongs only to system settings");
  assert.ok(dom.document.querySelector(".agent-sidebar-settings .writing-settings"));
  const companion = dom.document.querySelector(".agent-companion-chat");
  await click("共识与进度"); await click("持续成长"); await fill(".betterme-agent-center textarea", "尚未提交的个人目标");
  await click("收起 BetterMe Agent"); await click("打开 BetterMe Agent"); await click("共识与进度");
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".betterme-agent-center textarea")?.value, "尚未提交的个人目标");
  assert.ok(dom.document.querySelector(".agent-companion-chat") === companion);
  assert.equal(dom.localStorage.getItem("autosave-sentinel"), "disabled");
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="统一 Agent 来源"]')?.value, "current");
  assert.equal(await repository.load("isolated-sidebar"), undefined, "layout changes do not create or modify Agent settings");
});

for (const kind of ["native", "antigravity"] as const) {
  test(`settings show the active ${kind} selection until the configured model is explicitly chosen`, async () => {
    const state = emptyAgentState("isolated-sidebar");
    state.revision = 1;
    state.selection = { kind, ...(kind === "native" ? { providerId: "codex" as const } : {}), profileId: "", model: "synthetic-cli-model" };
    await repository.save(state, 0);
    await render();
    const field = dom.document.querySelector<HTMLSelectElement>('.agent-base-source-field select')!;
    const route = dom.document.querySelector('.agent-base-route')!;
    assert.match(route.textContent!, /synthetic-cli-model/);
    assert.doesNotMatch(route.textContent!, /fixture|API 模型推理/);
    assert.notEqual(field.value, "current");
    assert.equal((await repository.load("isolated-sidebar"))?.revision, 1);
    await act(async () => {
      field.value = "current";
      field.dispatchEvent(new dom.Event("change", { bubbles: true }));
    });
    assert.equal(field.value, "current");
    assert.equal((await repository.load("isolated-sidebar"))?.selection.kind, "current");
  });
}

test("writing and free-chat consent have distinct scopes and concurrent requests never borrow each other's grant", async () => {
  await render(); await click("检查当前简历"); await click("共识与进度"); await click("持续成长");
  await fill(".betterme-agent-center textarea", "仅合成目标：隔离授权哨兵"); await click("确认目标（不替换已有计划）");
  await click("模型与工具");
  const consent = (scope: string) => [...dom.document.querySelectorAll<HTMLInputElement>('.betterme-agent-consent input')].find(input => input.parentElement?.textContent?.includes(scope));
  const writing = consent("仅简历伴写"), companion = consent("仅自由对话");
  assert.ok(writing, "writing memory grant names its own entry point");
  assert.ok(companion, "free chat memory grant names a different entry point");
  assert.equal(writing.checked, false); assert.equal(companion.checked, false);
  await act(async () => writing.click()); assert.equal(companion.checked, false);
  await click("伴写对话"); await click("一起完善这条经历"); await click("请 Agent 进一步追问");
  assert.match(writingMemory ?? "", /隔离授权哨兵/);
  await click("自由对话"); await fill('[aria-label="发送给 Agent"]', "合成问题：不使用其他入口的授权"); await click("发送消息");
  assert.doesNotMatch(chatInput ?? "", /隔离授权哨兵/);
  assert.equal(writingSignal?.aborted, false, "switching to a second conversation keeps the first task alive");
  await act(async () => { resolveWriting({ questions: ["合成追问"], rationale: "隔离测试", evidenceQuotes: [] }); resolveChat(); });
  await click("模型与工具"); await act(async () => { writing.click(); companion.click(); });
  assert.equal(writing.checked, false); assert.equal(companion.checked, true);
  await click("伴写对话"); await click("自由对话"); await fill('[aria-label="发送给 Agent"]', "合成问题：这一次明确共享"); await click("发送消息");
  assert.match(chatInput ?? "", /隔离授权哨兵/);
  await act(async () => resolveChat());
  assert.equal((await repository.load("isolated-sidebar"))?.tasks.filter(task => task.status === "completed").length, 3);
});

test("writing feedback and candidate comparison scroll independently of its input and send controls", async () => {
  await render(); await click("检查当前简历"); await click("一起完善这条经历");
  const composer = dom.document.querySelector('[role="region"][aria-label="伴写输入"]');
  const discussion = dom.document.querySelector('[role="region"][aria-label="伴写建议与修改对照"]');
  assert.ok(composer); assert.ok(discussion);
  const input = dom.document.querySelector("#writing-answer"); assert.ok(input);
  assert.ok(composer.contains(input));
  assert.equal(discussion.contains(input), false);
  assert.ok([...composer.querySelectorAll("button")].some(button => button.textContent?.includes("请 Agent 进一步追问")));
});

test("running writing preserves the exact supplement through route, tab, hide and submission", async () => {
  await render(); await click("检查当前简历"); await click("一起完善这条经历");
  const supplement = "本人编写了接口重试校验";
  await fill("#writing-answer", supplement);
  const answer = dom.document.querySelector<HTMLTextAreaElement>("#writing-answer")!;
  await act(async () => [...dom.document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(item => item.parentElement?.textContent?.includes("我确认这段补充"))!.click());
  await click("请 Agent 整理候选表达");
  await click("模型与工具"); await click("共识与进度"); active = false; await render(); await click("收起 BetterMe Agent");
  assert.equal(writingSignal?.aborted, false); assert.equal(dom.document.querySelector("#writing-answer"), answer);
  assert.equal(answer.value, supplement);
  await act(async () => resolveWriting({ questions: ["如何验证接口重试？"], rationale: "隔离返回", evidenceQuotes: [] }));
  assert.equal(dom.document.querySelector<HTMLElement>(".agent-sidebar")?.hidden, true);
  assert.equal((await repository.load("isolated-sidebar"))?.tasks.at(-1)?.status, "completed");
  active = true; await render(); await click("打开 BetterMe Agent"); await click("当前经历");
  assert.equal(dom.document.querySelector("#writing-answer"), answer);
  assert.equal(answer.value, "", "the composer is ready for the next draft");
  const submitted = dom.document.querySelector<HTMLDetailsElement>(".writing-supplement-details");
  assert.ok(submitted);
  await act(async () => submitted.querySelector("summary")!.click());
  assert.equal(submitted.open, true);
  assert.equal(submitted.querySelector("p")?.textContent, supplement);
  assert.match(dom.document.querySelector(".writing-note")?.textContent ?? "", /如何验证接口重试/);
});

test("companion draft and request survive all sidebar surfaces without a second console", async () => {
  await render(); await click("打开 BetterMe Agent"); await click("自由对话");
  const composer = dom.document.querySelector(".agent-companion-chat-compose textarea");
  await fill(".agent-companion-chat-compose textarea", "未发送的上下文问题");
  await click("模型与工具"); await click("伴写对话"); await click("当前经历"); await click("自由对话");
  assert.ok(dom.document.querySelector(".agent-companion-chat-compose textarea") === composer);
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>(".agent-companion-chat-compose textarea")?.value, "未发送的上下文问题");
  await click("发送消息"); await click("共识与进度"); await click("收起 BetterMe Agent"); active = false; await render();
  assert.equal(chatSignal?.aborted, false);
  await act(async () => resolveChat());
  assert.equal(dom.document.querySelector<HTMLElement>(".agent-sidebar")?.hidden, true);
  await click("打开 BetterMe Agent");
  assert.match(dom.document.querySelector(".agent-companion-chat")?.textContent ?? "", /同一侧栏的完整回复/);
  assert.equal((await repository.load("isolated-sidebar"))?.tasks.at(-1)?.status, "completed");
});

test("sidebar tabs support arrow navigation and closing returns focus to the opener", async () => {
  await render(); const opener = dom.document.querySelector<HTMLButtonElement>(".agent-sidebar-launcher")!;
  await act(async () => { opener.focus(); opener.click(); });
  assert.equal(dom.document.querySelector(".agent-sidebar")?.getAttribute("data-state"), "open");
  const tabs = dom.document.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  await act(async () => tabs[0]!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  assert.equal(tabs[1]!.getAttribute("aria-selected"), "true");
  assert.ok(dom.document.activeElement === tabs[1]);
  await act(async () => tabs[1]!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const sidebar = dom.document.querySelector<HTMLElement>(".agent-sidebar")!;
  assert.equal(sidebar.dataset.state, "closed");
  assert.ok(dom.document.activeElement === opener);
  await act(async () => sidebar.dispatchEvent(new dom.AnimationEvent("animationend", { animationName: "agent-sidebar-exit", bubbles: true })));
  assert.equal(sidebar.hidden, true);
});

test("help starts with contextual topics without switching views and restores origin on exit", async () => {
  await render(); await click("打开 BetterMe Agent"); await click("模型与工具");
  const help = dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 使用指南"]')!;
  assert.equal(help.querySelector("span"), null, "guide launcher stays icon-only");
  await act(async () => help.focus()); await click("打开 Agent 使用指南");
  assert.equal(dom.document.querySelector<HTMLDialogElement>("dialog.agent-help-home")?.open, true);
  assert.equal(dom.document.querySelector('[role="tab"][aria-selected=true]')?.textContent, "模型与工具");
  assert.match(dom.document.querySelector('[aria-label="常用帮助"] button')?.textContent ?? "", /让助手可以开始工作/);
  assert.equal(dom.document.querySelectorAll('[aria-label="常用帮助"] button').length, 3);
  assert.equal(dom.document.querySelector<HTMLDetailsElement>(".agent-help-more")?.open, false);
  assert.equal(dom.document.querySelector(".agent-help-resume"), null);
  assert.equal(dom.document.querySelectorAll(".agent-help-topics button").length, 8);
  assert.equal(dom.document.querySelector(".agent-workflow-guide"), null);
  await click("完善一条简历经历");
  assert.match(dom.document.querySelector("#agent-tutorial-title")?.textContent ?? "", /原文、旁批/);
  assert.equal(dom.document.querySelector<HTMLDetailsElement>(".agent-guide-more")?.open, false);
  await click("所有主题"); assert.ok(dom.document.querySelector(".agent-help-home"));
  assert.equal(dom.document.querySelectorAll("dialog[open]").length, 1);
  await act(async () => dom.document.querySelector("dialog.agent-help-home")!.dispatchEvent(new dom.Event("cancel", { cancelable: true })));
  assert.equal(dom.document.querySelector('[role="tab"][aria-selected=true]')?.textContent, "模型与工具");
  assert.equal(dom.document.activeElement, help);
  assert.equal(await repository.load("isolated-sidebar"), undefined);
});

test("contextual tutorial keeps writing drafts and stable portal nodes through every chapter", async () => {
  await render(); await click("检查当前简历"); await click("一起完善这条经历"); await fill("#writing-answer", "教程前的未发送草稿");
  const answer = dom.document.querySelector("#writing-answer");
  await click("打开 Agent 使用指南"); await click("安全地提供项目资料");
  assert.equal(dom.document.querySelectorAll('.agent-workflow-guide').length, 1);
  assert.equal(dom.document.querySelector<HTMLDialogElement>('dialog.agent-workflow-guide')?.open, true);
  assert.equal(dom.document.querySelector<HTMLElement>('.agent-sidebar-work')?.hidden, false, "real controls stay visible behind the spotlight");
  for (let index = 0; index < 7; index++) await click("下一步");
  assert.match(dom.document.querySelector('.agent-workflow-guide')?.textContent ?? "", /没响应时，不猜测进度/);
  await click("完成引导，返回工作");
  assert.ok(dom.document.querySelector("#writing-answer") === answer);
  assert.equal(dom.document.querySelector<HTMLTextAreaElement>("#writing-answer")?.value, "教程前的未发送草稿");
  assert.equal(await repository.load("isolated-sidebar"), undefined);
});

test("help opens the selected topic, restores focus and locates without sending requests", async () => {
  await render(); await click("打开 BetterMe Agent");
  const help = dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 使用指南"]')!;
  await act(async () => help.focus()); await click("打开 Agent 使用指南"); await click("安全地提供项目资料");
  await click("第 6 节：收起继续，重载先核对"); await click("返回工作"); assert.ok(dom.document.activeElement === help);
  await click("打开 Agent 使用指南"); await click("找回记录与备份"); assert.match(dom.document.querySelector("h2#agent-tutorial-title")?.textContent ?? "", /收起继续/);
  assert.equal(dom.document.querySelector('[role="tab"][aria-selected=true]')?.textContent, "共识与进度", "resuming prepares the real lesson surface without executing it");
  await click("找到备份与历史");
  assert.equal(dom.document.querySelector('[role="tab"][aria-selected=true]')?.textContent, "共识与进度");
  assert.equal(dom.document.activeElement?.className, "agent-guide-coach");
  await click("伴写对话"); assert.match(dom.document.querySelector(".agent-guide-coach")?.textContent ?? "", /已切换视图/);
  await click("回到本节入口"); await click("返回本节教程");
  assert.match(dom.document.querySelector("h2#agent-tutorial-title")?.textContent ?? "", /收起继续/);
  assert.equal(await repository.load("isolated-sidebar"), undefined, "teaching and locating do not create actual Agent tasks");
});

test("an active writing task completes behind a tutorial and keeps the exact submitted supplement", async () => {
  const supplement = "运行中仍保留的草稿";
  await render(); await click("检查当前简历"); await click("一起完善这条经历"); await fill("#writing-answer", supplement);
  const answer = dom.document.querySelector<HTMLTextAreaElement>("#writing-answer")!;
  await act(async () => [...dom.document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(item => item.parentElement?.textContent?.includes("我确认这段补充"))!.click());
  await click("请 Agent 整理候选表达"); await click("打开 Agent 使用指南"); await click("安全地提供项目资料"); await click("下一步");
  assert.equal(writingSignal?.aborted, false); active = false; await render(); await click("收起 BetterMe Agent");
  assert.equal(answer.value, supplement);
  await act(async () => resolveWriting({ questions: ["测试已完成，继续核对"], rationale: "隔离返回", evidenceQuotes: [] }));
  assert.equal(dom.document.querySelector("#writing-answer"), answer);
  assert.equal(answer.value, "", "the composer is ready for the next draft");
  assert.equal(dom.document.querySelector(".writing-supplement-details > p")?.textContent, supplement);
  assert.equal((await repository.load("isolated-sidebar"))?.tasks.at(-1)?.status, "completed");
});

test("real-control spotlight follows the visible target, hides across tabs and never executes it", async () => {
  await render(); await click("打开 BetterMe Agent");
  const target = dom.document.querySelector<HTMLElement>('[data-agent-guide="agent-backup"]')!;
  Object.defineProperty(target, "getClientRects", { configurable: true, value: () => [new dom.DOMRect(100, 200, 250, 30)] });
  Object.defineProperty(target, "getBoundingClientRect", { configurable: true, value: () => new dom.DOMRect(100, 200, 250, 30) });
  let scrollCalls = 0;
  Object.defineProperty(target, "scrollIntoView", { configurable: true, value: () => scrollCalls++ });
  await click("打开 Agent 使用指南"); await click("安全地提供项目资料"); await click("第 6 节：收起继续，重载先核对"); await click("找到备份与历史");
  const ring = dom.document.querySelector<HTMLElement>(".agent-guide-spotlight")!;
  assert.ok(ring); assert.equal(ring.style.left, "96px"); assert.equal(ring.style.top, "196px");
  assert.equal(ring.style.width, "258px"); assert.equal(ring.getAttribute("aria-hidden"), "true");
  await click("刷新目标高亮"); assert.ok(dom.document.activeElement === target);
  assert.equal(scrollCalls, 0, "the guide must never move the workspace scroll position");
  const details = target.closest("details"); assert.ok(details instanceof dom.HTMLDetailsElement);
  assert.equal(details.open, false, "locating focuses, but does not open or execute a real control");
  await click("伴写对话"); assert.equal(dom.document.querySelector(".agent-guide-spotlight"), null);
  await click("结束本次定位"); assert.equal(dom.document.querySelector(".agent-guide-coach"), null);
  assert.equal(await repository.load("isolated-sidebar"), undefined);
});

test("selected and primary hover states pair foreground/background instead of transparent white text", () => {
  const css = readFileSync(new URL("../src/components/agent-sidebar.css", import.meta.url), "utf8");
  assert.match(css, /--color-soft:var\(--ui-canvas\)/);
  assert.match(css, /button\[aria-pressed=true\]:hover:not\(:disabled\)[^{]*\{background:var\(--ui-action\);color:var\(--ui-on-action\)/);
  assert.match(css, /hover:hover/);
});

test("reader choice is explicit, scoped and disabled during a task without changing its model", async () => {
  let checks = 0;
  const client: UnderstandingClient = { ...defaultUnderstandingClient, getCapabilities: async () => {
    checks++; return [{ id: "compatible-reader", name: "Compatible fixture", available: true, supported: true }, { id: "unsupported-reader", name: "Unsupported fixture", available: true, supported: false, reason: "No controlled protocol" }];
  } };
  await render(client);
  assert.equal(checks, 0, "hidden settings do not query or launch tools");
  await click("打开 BetterMe Agent"); await click("模型与工具");
  const select = dom.document.querySelector<HTMLSelectElement>('[aria-label="项目阅读运行方式"]')!;
  assert.equal(select.value, "model");
  assert.equal(select.querySelector<HTMLOptionElement>('option[value="unsupported-reader"]')?.disabled, true);
  await act(async () => { select.value = "compatible-reader"; select.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(dom.localStorage.getItem("betterme.project-reader.v1:isolated-sidebar"), "compatible-reader");
  assert.equal(await repository.load("isolated-sidebar"), undefined, "selecting a reader does not execute or change the model");
  await click("检查当前简历"); await click("一起完善这条经历"); await fill("#writing-answer", "本人实现回执校验");
  await act(async () => [...dom.document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(item => item.parentElement?.textContent?.includes("我确认这段补充"))!.click());
  await click("请 Agent 整理候选表达"); await click("模型与工具");
  assert.equal(select.disabled, true); assert.equal(writingSignal?.aborted, false);
  assert.equal(dom.document.querySelector<HTMLSelectElement>('[aria-label="统一 Agent 来源"]')?.value, "current");
  await act(async () => resolveWriting({ questions: ["如何核对？"], rationale: "隔离返回", evidenceQuotes: [] }));
  assert.equal(select.disabled, false); assert.equal(select.value, "compatible-reader");
});

test("formal App installs the stable shell and its CSS never reserves a vertical conversation track", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /<AgentSidebarProvider\s+desktopPage=\{page\}\s+hideLauncher=\{page === "agent" && !mainWindowHidden\}[\s\S]*?>\s*<DesktopShell\b/);
  assert.match(app, /<DesktopShell[^\n]*mainHidden=\{mainWindowHidden\} setMainHidden=\{setMainWindowHiddenTracked\}/);
  assert.match(app, /<DesktopShell[^\n]*><div className="studio-app compact-chrome">/);
  assert.equal((app.match(/<AgentSidebarProvider\b/g) ?? []).length, 1);
  assert.match(app, /<\/DesktopShell>\s*<div className="no-print">\s*<NetworkSettingsModal/);
  const css = readFileSync(new URL("../src/components/agent-sidebar.css", import.meta.url), "utf8");
  assert.match(css, /\.writing-shell\.is-docked\{[^}]*grid-template-rows:auto minmax\(0,1fr\)/);
});

test("hideLauncher omits floating pet launcher on full Agent Workspace while keeping sidebar shell intact", async () => {
  await render(undefined, false);
  assert.ok(dom.document.querySelector(".agent-sidebar-launcher"), "launcher renders by default outside full Agent Workspace");

  await render(undefined, true);
  assert.equal(dom.document.querySelector(".agent-sidebar-launcher"), null, "hideLauncher hides floating pet launcher so it never occludes AgentWorkspace composer");
  assert.ok(dom.document.querySelector(".agent-sidebar"), "sidebar shell remains mounted");
});

test("failed writing cards offer safe next steps and only known Host receipts deep-link", async () => {
  const state = emptyAgentState("isolated-sidebar"); state.revision = 1;
  const old = { id: "old-writing", origin: "writing" as const, status: "failed" as const, label: "隔离伴写", destination: "隔离模型",
    at: "2026-12-16T06:00:00Z", updatedAt: "2026-12-16T06:00:00Z", memoryIds: [],
    detail: "任务处于 failed，没有完整伴写回执；原始输出保留，未自动重试。" };
  state.tasks.push(old, { ...old, id: "new-writing", failure: { code: "model_provider_429", hostTaskId: "ct_synthetic" } });
  await repository.save(state, 0);
  await render();
  await click("BetterMe Agent · 记忆与进度");
  await click("任务");
  const list = dom.document.querySelector('[aria-label="Agent 任务记录"]');
  assert.ok(list);
  assert.match(list.textContent ?? "", /旧记录没有保存可确认/);
  assert.match(list.textContent ?? "", /429/);
  assert.equal(list.querySelectorAll("time").length, 2, "duplicates preserve distinct attempts");
  assert.equal([...list.querySelectorAll("button")].filter(button => button.textContent === "查看这次执行轨迹").length, 1);
  assert.equal([...list.querySelectorAll("button")].some(button => /重试|重发/.test(button.textContent ?? "")), false);
});

test("studio footer separates compact storage status from secondary shortcuts without losing information", async()=>{
  const {AppStatusFooter}=await import("../src/app-shell/AppStatusFooter");
  const element=dom.document.createElement("div");dom.document.body.append(element);root=createRoot(element as unknown as HTMLElement);
  const props={page:"resume" as const,undoFeedback:"已撤销",autoSaveSettings:{enabled:false,trigger:"blur" as const,delayMs:1000,historyIntervalMs:60_000},saveShortcutLabel:"⌘ S",cmdShortcutLabel:"⌘ K"};
  for(const language of ["zh","en"]){
    await act(async()=>root!.render(<AppStatusFooter {...props} t={(zh,en)=>language==="zh"?zh:en}/>));
    const toolbar=element.querySelector(".studio-footer")!;
    const status=toolbar.querySelector(".studio-footer-status")!,hint=toolbar.querySelector(".studio-footer-hint")!;
    assert.equal(status.querySelector("svg")?.getAttribute("aria-hidden"),"true");
    assert.match(status.querySelector(".studio-footer-copy")?.textContent??"",language==="zh"?/本地优先存储/:/Local-first storage/);
    assert.match(hint.textContent??"",language==="zh"?/自动保存已关闭/:/Autosave is off/);
    assert.match(status.getAttribute("title")??"",/⌘ S/);
    assert.match(status.getAttribute("title")??"",/⌘ K/);
    assert.match(status.textContent??"",/已撤销/);
  }
  const css=readFileSync(new URL("../src/studio.css",import.meta.url),"utf8");
  assert.match(css,/container:\s*studio-status\s*\/\s*inline-size/);
  assert.match(css,/@container studio-status \(max-width: 420px\)\s*\{\s*\.studio-footer > \.studio-footer-hint \{ display:none;/);
});
